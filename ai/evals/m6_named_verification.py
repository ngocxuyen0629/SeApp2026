"""Evaluate version matching and evidence verification without changing Validate."""
import asyncio
import json
from time import perf_counter

import httpx

from app.core.paper_identity import arxiv_id, title_key
from app.directions.schemas import FoundPaper, GapInput, VerifyGapRequest
from app.directions.service import VerificationEngine, VerificationError, _check_pdf
from app.papers.schemas import PaperMetadata
from evals.m6_clef_triage import READ_PDF, REFUTE, SUPPORT
from processed_pdf.open_access import public_web_url


def published_version(records):
    """Recognize a preprint/publisher pair only with matching bibliographic evidence."""
    if len(records) != 2 or any(record is None for record in records):
        return None
    preprints = [record for record in records if arxiv_id(record.source_url) or arxiv_id(record.doi)]
    if len(preprints) != 1:
        return None
    preprint = preprints[0]
    publication = next(record for record in records if record is not preprint)
    source = public_web_url(publication.source_url)
    if source is None or source.host == "openalex.org":
        return None
    location = json.loads(publication.metadata_json or "{}").get("primary_location") or {}
    if location.get("version") != "publishedVersion" or (location.get("source") or {}).get("type") not in {
        "conference", "journal", "book series", "ebook platform"
    }:
        return None
    title = title_key(preprint.title or "")
    author_keys = [tuple(" ".join(author.casefold().split()) for author in record.authors) for record in records]
    abstracts = [" ".join((record.abstract_text or "").split()) for record in records]
    if (title and title == title_key(publication.title or "") and author_keys[0] and all(author_keys[0])
            and author_keys[0] == author_keys[1] and abstracts[0] and abstracts[0] == abstracts[1]):
        return publication.external_id
    return None


async def verify_named_action(model_factory, case, picked, papers):
    """Run the actual scope/synthesis and, if selected, one actual PDF check."""
    started = perf_counter()
    identity = picked["identity"]
    if identity["status"] not in ("matched", "verified_versions") or picked["next"] not in (READ_PDF, REFUTE, SUPPORT):
        return {"verdict": "NEEDS_REVIEW", "pdf_attempted": False, "seconds": 0}
    paper_id = identity["selected_id"]
    paper = next(paper for paper in papers if paper["paper_id"] == paper_id)
    row = next(row for row in picked["papers"] if row["paper_id"] == paper_id)
    req = VerifyGapRequest(gap=GapInput(title=case["gap"], description=""))
    meta = PaperMetadata(source_provider="openalex", external_id=paper_id, title=paper["title"],
                         doi=paper["doi"], source_url=paper["url"], abstract_text=paper["abstract"])
    decision = picked["next"]
    quote = row["stance"]["quote"]
    found = FoundPaper(provider="openalex", external_id=paper_id, title=paper["title"], doi=paper["doi"],
                       url=paper["url"], stance={REFUTE: "CONTRADICTING", SUPPORT: "SUPPORTING"}.get(decision, "CONTEXTUAL"),
                       quote=quote, claim=quote or "")
    pdf_attempted = decision == READ_PDF
    state = {"req": req, "rounds": 1, "matches": [(paper_id, None, meta)]}
    try:
        async with asyncio.timeout(45):
            if pdf_attempted:
                checked = await _check_pdf(model_factory, req, found, row["detail"]["condition"])
                if checked is None:
                    return {"verdict": "NEEDS_REVIEW", "pdf_attempted": True, "pdf_evidence": False,
                            "paper_id": paper_id, "reasoning": "No verified PDF evidence returned by the resolver and reader.",
                            "seconds": round(perf_counter() - started, 3)}
                found, page_text = checked
                state["pdf_text"] = {paper_id: page_text}
            state["classified"] = {paper_id: found}
            result = await VerificationEngine(model_factory, None)._assess(state)
    except (TimeoutError, VerificationError) as error:
        return {"verdict": "NEEDS_REVIEW", "pdf_attempted": pdf_attempted,
                "error": getattr(error, "code", type(error).__name__), "seconds": round(perf_counter() - started, 3)}
    return {"verdict": result["verdict"], "reasoning": result["reasoning"], "scope_check": result["scope_check"],
             "needs_more_search": result["needs_more_search"],
            "paper_id": paper_id, "pdf_attempted": pdf_attempted, "pdf_page": found.pdf_page,
            "quote": found.quote, "seconds": round(perf_counter() - started, 3)}


async def version_metadata(client, matched):
    """Read version metadata only for a two-record title collision."""
    if len(matched) != 2:
        return None
    records = []
    for paper in matched:
        try:
            record = await client.get(paper["paper_id"])
        except httpx.HTTPError:
            return None
        if record is None or record.external_id != paper["paper_id"] or (
            " ".join((record.abstract_text or "").split()) != " ".join(paper["abstract"].split())
        ):
            return None
        records.append(record)
    return published_version(records)
