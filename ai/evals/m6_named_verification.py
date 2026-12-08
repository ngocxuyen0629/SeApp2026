"""Evaluate the verdict after named-source triage."""
import asyncio
from time import perf_counter

from app.directions.schemas import FoundPaper, GapInput, VerifyGapRequest
from app.directions.service import PDF_CHECK_SECONDS, VerificationEngine, VerificationError, _check_pdf
from app.papers.schemas import PaperMetadata
from evals.m6_clef_triage import READ_PDF, REFUTE, SUPPORT


async def verify_named_action(model_factory, case, picked, papers):
    """Run the actual scope/synthesis and, if selected, one actual PDF check."""
    started = perf_counter()
    identity = picked["identity"]
    if identity["status"] not in ("matched", "same_title") or picked["next"] not in (READ_PDF, REFUTE, SUPPORT):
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
        async with asyncio.timeout(PDF_CHECK_SECONDS if pdf_attempted else 45):
            if pdf_attempted:
                checked = await _check_pdf(model_factory, req, found, row["detail"]["condition"])
                if checked is None:
                    return {"verdict": "NEEDS_REVIEW", "pdf_attempted": True, "pdf_evidence": False,
                            "paper_id": paper_id, "reasoning": "No verified PDF evidence returned by the resolver and reader.",
                            "seconds": round(perf_counter() - started, 3)}
                found, page_text = checked
                state["full_text_evidence"] = {paper_id: page_text}
            state["classified"] = {paper_id: found}
            result = await VerificationEngine(model_factory, None)._assess(state)
    except (TimeoutError, VerificationError) as error:
        return {"verdict": "NEEDS_REVIEW", "pdf_attempted": pdf_attempted,
                "error": getattr(error, "code", type(error).__name__), "seconds": round(perf_counter() - started, 3)}
    return {"verdict": result["verdict"], "reasoning": result["reasoning"], "scope_check": result["scope_check"],
             "needs_more_search": result["needs_more_search"],
            "paper_id": paper_id, "pdf_attempted": pdf_attempted, "pdf_page": found.pdf_page,
            "quote": found.quote, "seconds": round(perf_counter() - started, 3)}
