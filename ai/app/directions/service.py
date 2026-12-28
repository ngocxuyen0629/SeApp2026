"""Gap verification pipeline (M6) as a finite LangGraph.

Search may loop once when evidence is insufficient. The verdict and any
proposed directions pass the citation guard before Java saves the report.
Internal streams can resume the graph from a durable checkpoint.
"""
import asyncio
import json
import logging
import re
from itertools import chain, zip_longest
from typing import TypedDict

import httpx

from fastapi import HTTPException
from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.graph import END, START, StateGraph
from ..core.workflow_checkpoint import invoke_workflow
from processed_pdf.ar5iv import HtmlDocument, fetch_ar5iv
from processed_pdf.open_access import PdfFetchTimeout, fetch_full_text

from ..core.config import settings
from ..core.llm.fallback import invoke_with_nvidia_fallback
from ..core.llm.fallback import is_transient_provider_error as _is_transient_provider_error
from ..core.llm.factory import create_chat_model
from ..core.llm.structured import decode_tool_containers, tool_arguments
from ..core.paper_identity import arxiv_id, is_arxiv, normalize_doi, source_identifier, title_key
from ..papers.openalex_client import OpenAlexClient
from ..papers.schemas import PaperMetadata
from .clef import remove_duplicate_directions
from .clef_classification import classify_papers_with_clef, filter_papers_with_clef
from .prompts import (
    GAP_VERIFY_SYSTEM,
    classification_prompt,
    directions_prompt,
    query_prompt,
    scope_prompt,
    synthesis_prompt,
)
from app.core.citation_anchors import CitationAnchor, validated_anchors

from .schemas import (
    DirectionItem,
    FoundPaper,
    QueryItem,
    ScoreItem,
    VERDICTS,
    VerifyGapRequest,
    VerifyGapResponse,
)


class VerificationError(HTTPException):
    def __init__(self, status_code: int, code: str, message: str):
        super().__init__(status_code, message)
        self.code = code


logger = logging.getLogger(__name__)

MAX_SEARCH_ROUNDS = 2  # one deliberate second round when evidence stays thin
HTML_CHECK_SECONDS = 60
PDF_FETCH_SECONDS = 75
PDF_CHECK_SECONDS = PDF_FETCH_SECONDS + 45

SCORE_SCHEMA = {"type": ["object", "null"], "properties": {"value": {"type": ["integer", "null"], "minimum": 1, "maximum": 5}, "rationale": {"type": "string"}},
                "required": ["value"]}


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip().lower()


def _scope_excerpt(source: str, quote: str, conditions: list[dict]) -> str:
    fragments = [quote, *(condition["evidence"] for condition in conditions
                          if condition.get("evidence_kind") != "SOURCE_IDENTITY")]
    spans = []
    for fragment in fragments:
        pattern = r"\s+".join(re.escape(word) for word in fragment.split())
        if not (match := re.search(pattern, source, re.IGNORECASE)):
            return source.strip()
        spans.append(match.span())
    return source[min(start for start, _ in spans):max(end for _, end in spans)]


def _key(paper: PaperMetadata) -> str:
    if paper.doi:
        return "doi:" + _norm(paper.doi).removeprefix("https://doi.org/")
    if paper.external_id:
        return f"provider:{_norm(paper.source_provider)}:{_norm(paper.external_id)}"
    return "title:" + _norm(paper.title) if paper.title else ""


def _source_key(paper: PaperMetadata) -> str:
    title = title_key(paper.title or "")
    return f"title:{title}" if title else _key(paper)


def source_priority(abstract: str | None, url: str | None, doi: str | None) -> tuple[bool, bool, bool]:
    preprint = is_arxiv(url or "") or bool(arxiv_id(normalize_doi(doi)))
    return bool((abstract or "").strip()), not preprint, bool(url or doi)


async def _tool_call(model_factory, name: str, schema: dict, prompt: str, *, validation_schema: dict | None = None) -> dict:
    tool = {
        "type": "function",
        "function": {"name": name, "description": name.replace("_", " "), "parameters": schema},
    }
    max_tokens = settings.llm_max_tokens
    retry_note = ""
    for attempt in range(2):
        try:
            model = model_factory(max_tokens=max_tokens).bind_tools(
                [tool], tool_choice={"type": "function", "function": {"name": name}}
            )
            message = await invoke_with_nvidia_fallback(
                model.ainvoke, [SystemMessage(content=GAP_VERIFY_SYSTEM), HumanMessage(content=prompt + retry_note)],
                tool=tool, max_tokens=max_tokens, label=f"M6 {name}", can_fallback=attempt > 0,
            )
        except ValueError as error:
            raise VerificationError(503, "M6_CONFIGURATION", "LLM configuration unavailable") from error
        except Exception as error:
            logger.warning("M6 tool=%s attempt=%s code=M6_PROVIDER_UNAVAILABLE type=%s",
                           name, attempt + 1, type(error).__name__)
            if attempt == 0 and _is_transient_provider_error(error):
                await asyncio.sleep(0.5)
                continue
            raise VerificationError(502, "M6_PROVIDER_UNAVAILABLE", "LLM gateway unavailable") from error
        truncated = (getattr(message, "response_metadata", {}) or {}).get("finish_reason") == "length"
        # Some gateway models ignore the forced tool_choice and write the JSON object as text.
        args = None if truncated else tool_arguments(message, name)
        if args is None:
            reason = "Truncated LLM response" if truncated else "Missing structured tool call"
            logger.warning("M6 tool=%s attempt=%s code=M6_INVALID_OUTPUT: %s", name, attempt + 1, reason)
            if attempt == 1:
                raise VerificationError(502, "M6_INVALID_OUTPUT", reason)
            # Regenerate once from the original evidence, never from untrusted failed output.
            retry_note = (f"\nYour previous response was incomplete. Call {name} exactly once with complete "
                          "arguments matching its schema. Keep every explanation concise; no prose outside the tool call.")
            if truncated:
                max_tokens = max(max_tokens, min(8192, max_tokens * 2))
            continue
        try:
            output_schema = validation_schema if validation_schema is not None else schema
            args = decode_tool_containers(args, output_schema)
            _validate(args, output_schema)
            return args
        except VerificationError as error:
            logger.warning("M6 tool=%s code=%s: %s", name, error.code, error.detail)
            raise


def _validate(value, schema, path="$"):
    """Validate the small JSON-schema subset used by M6 tools before consuming it."""
    types = schema.get("type", [])
    types = [types] if isinstance(types, str) else types
    checks = {"object": lambda v: isinstance(v, dict), "array": lambda v: isinstance(v, list),
              "string": lambda v: isinstance(v, str), "integer": lambda v: type(v) is int,
              "number": lambda v: type(v) in (int, float), "boolean": lambda v: type(v) is bool,
              "null": lambda v: v is None}
    if not any(checks[t](value) for t in types) or ("enum" in schema and value not in schema["enum"]):
        raise VerificationError(502, "M6_INVALID_OUTPUT", f"Invalid structured LLM response at {path}: expected {types}, got {type(value).__name__}")
    if isinstance(value, dict):
        if any(k not in value for k in schema.get("required", [])):
            raise VerificationError(502, "M6_INVALID_OUTPUT", f"Incomplete structured LLM response at {path}")
        for key, item in value.items():
            if key in schema.get("properties", {}):
                _validate(item, schema["properties"][key], f"{path}.{key}")
    elif isinstance(value, list):
        for index, item in enumerate(value):
            _validate(item, schema["items"], f"{path}[{index}]")
    elif type(value) in (int, float):
        import math
        if not math.isfinite(value) or value < schema.get("minimum", -math.inf) or value > schema.get("maximum", math.inf):
            raise VerificationError(502, "M6_INVALID_OUTPUT", f"Invalid numeric LLM response at {path}")


def _schema(properties: dict, required: list[str]) -> dict:
    return {"type": "object", "properties": properties, "required": required}


def _gap_score(v) -> ScoreItem | None:
    return ScoreItem(**v) if v is not None else None


async def _generate_queries(model_factory, req: VerifyGapRequest, follow_up: str = "") -> list[QueryItem]:
    evidence = "\n".join(f"- {e.text}" for e in req.gap_evidence)
    prompt = query_prompt(
        f"{req.gap.title}\n{req.gap.description}", evidence, req.profile_summary, req.max_queries, follow_up
    )
    schema = _schema(
        {"queries": {"type": "array", "items": {"type": "object", "properties": {
            "query": {"type": "string"}, "purpose": {"type": "string"}}, "required": ["query"]}}},
        ["queries"],
    )
    raw = await _tool_call(model_factory, "plan_verification_queries", schema, prompt)
    items = [QueryItem(query=q.get("query", ""), purpose=q.get("purpose", ""))
             for q in raw.get("queries", []) if (q.get("query") or "").strip()]
    if not items:
        raise VerificationError(502, "M6_INVALID_OUTPUT", "LLM returned no verification queries")
    return items[: req.max_queries]


async def _classify(model_factory, req: VerifyGapRequest, paper: PaperMetadata, *,
                    recheck_named_abstract: bool = False) -> FoundPaper:
    abstract = (paper.abstract_text or "").strip()
    meta = f"Title: {paper.title}\nYear: {paper.publication_year} Venue: {paper.venue}"
    prompt = classification_prompt(f"{req.gap.title}\n{req.gap.description}", f"{meta}\n\nAbstract:\n{abstract or '(none)'}")
    if recheck_named_abstract:
        prompt += (
            "\nIndependently verify the claim about this exact publication against the full abstract. "
            "A directly reported fact establishes a reporting claim about this publication without evidence "
            "from other papers. When values and labels are listed in parallel in one sentence, pair them "
            "in order: the first value belongs to the first label, the second to the second label. "
            "For a claim assigning a value to the wrong label, select CONTRADICTING and cite the full "
            "verbatim sentence containing both sequences. Use CONTEXTUAL if any required detail is missing."
        )
    schema = _schema(
        {"stance": {"type": "string", "enum": list(("SUPPORTING", "CONTRADICTING", "CONTEXTUAL"))},
         "claim": {"type": "string"},
         "quote": {"type": ["string", "null"]},
         "confidence": {"type": "number"}},
        ["stance", "claim", "confidence"],
    )
    raw = await _tool_call(model_factory, "classify_paper_for_gap", schema, prompt)
    # Only verbatim abstract quotes are kept: fabricated evidence never reaches the report.
    haystack = _norm(abstract)
    quote = raw.get("quote")
    quote = quote if quote and _norm(quote) and _norm(quote) in haystack else None
    stance = raw.get("stance") if raw.get("stance") in ("SUPPORTING", "CONTRADICTING", "CONTEXTUAL") else "CONTEXTUAL"
    confidence = raw.get("confidence") or 0
    if not abstract or not quote:  # ungrounded claims cannot decide the verdict
        stance, confidence = "CONTEXTUAL", 0
    return FoundPaper(
        provider=paper.source_provider, external_id=paper.external_id, title=paper.title or "",
        year=paper.publication_year, venue=paper.venue, doi=paper.doi, url=paper.source_url,
        stance=stance, claim=str(raw.get("claim") or ""), quote=quote,
        confidence=max(0.0, min(1.0, float(confidence))),
    )


def _named_doi(req: VerifyGapRequest) -> str | None:
    matches = {normalize_doi(doi.rstrip(".,;:)]}")) for doi in re.findall(
        r'(?i)\b10\.\d{4,9}/[^\s<>\"?#\]]+', f"{req.gap.title}\n{req.gap.description}",
    )}
    return next(iter(matches)) if len(matches) == 1 else None


async def _synthesize(model_factory, req: VerifyGapRequest, papers: list[FoundPaper],
                      texts: list[str | None] | None = None, *, citation_repair: bool = False) -> dict:
    items = "\n".join(
        f"- P{i} [{p.stance}] {p.title} ({p.year or '?'}): {p.claim} "
        f"({p.location or ('PDF p. ' + str(p.pdf_page) if p.pdf_page else 'Abstract')} quote: {p.quote or 'no verbatim quote'})"
        + (f"\n  DOI from search metadata: {p.doi}" if p.doi else "")
        + (f"\n  Context from the same source: {text[:6000]}"
           if p.stance != "CONTEXTUAL" and p.quote and text and _norm(text) != _norm(p.quote) else "")
        for i, (p, text) in enumerate(zip_longest(papers, texts or []), 1)
    )
    schema = _schema({
        "verdict": {"type": "string", "enum": list(VERDICTS)},
        "reasoning_summary": {"type": "string"},
        "insufficient_evidence": {"type": "boolean"},
        "novelty": SCORE_SCHEMA,
        "feasibility": SCORE_SCHEMA,
        "impact": SCORE_SCHEMA,
        "known_limitations": {"type": ["array", "string"], "items": {"type": "string"}},
        "citation_anchors": {"type": "array", "items": _schema({
            "text": {"type": "string"},
            "evidence_ids": {"type": "array", "items": {"type": "string"}},
        }, ["text", "evidence_ids"])},
        "pdf_candidate_id": {"type": ["string", "null"]},
    }, ["verdict", "reasoning_summary"])
    project_evidence = "\n".join(
        f"- {f'E{i}' if item.evidence_id and item.text.strip() else '(context only)'} "
        f"{item.paper_title or 'Source title unavailable'}: {item.text}"
        for i, item in enumerate(req.gap_evidence, 1)
    )
    prompt = synthesis_prompt(f"{req.gap.title}\n{req.gap.description}", items, project_evidence, req.discovery_questions)
    if citation_repair:
        prompt += ("\nValidation error M6_CITATION_REQUIRED: the previous report had no valid citation. "
                   "Choose one relevant excerpt with an E# or P# ID and quote one complete sentence from it verbatim "
                   "as a standalone known_limitations item. Copy that identical string to citation_anchors[].text "
                   "and put only its exact E# or P# ID in evidence_ids. Do not strengthen the verdict or invent evidence.")
    raw = await _tool_call(model_factory, "synthesize_verification", schema, prompt)
    limitations = raw.get("known_limitations", [])
    raw["known_limitations"] = [limitations] if isinstance(limitations, str) else limitations
    return raw


def _citation_anchors(raw: dict, reasoning: str, req: VerifyGapRequest, excerpts: list[str | None],
                      papers: list[FoundPaper]) -> list[CitationAnchor]:
    allowed = {f"E{i}" for i, item in enumerate(req.gap_evidence, 1) if item.evidence_id and item.text.strip()}
    allowed.update(f"P{i}" for i, (excerpt, paper) in enumerate(zip(excerpts, papers), 1)
                   if excerpt and _norm(excerpt) and _norm(excerpt) in _norm(paper.quote or ""))
    passages = [reasoning, *(item for item in raw.get("known_limitations", []) if isinstance(item, str))]
    return validated_anchors(raw.get("citation_anchors"), passages, allowed)


_SOURCE_LABEL = re.compile(r"\[(?P<bracketed>[EP][1-9]\d*)\]|\b(?P<bare>[EP][1-9]\d*)\b")


def _name_sources(reasoning: str, raw: dict, req: VerifyGapRequest, scope_papers: list[tuple[FoundPaper, str | None]]) -> str:
    names = {
        f"E{i}": item.paper_title or "the project source"
        for i, item in enumerate(req.gap_evidence, 1) if item.evidence_id and item.text.strip()
    }
    names.update({f"P{i}": paper.title or "the validation source" for i, (paper, _) in enumerate(scope_papers, 1)})
    # Keep identifiers that were already part of the supplied research text.
    source_text = "\n".join([
        req.gap.title, req.gap.description,
        *(f"{item.paper_title or ''}\n{item.text}" for item in req.gap_evidence),
        *(f"{paper.title}\n{paper.quote or ''}\n{text or ''}" for paper, text in scope_papers),
    ])
    for match in _SOURCE_LABEL.finditer(source_text):
        names.pop(match.group("bracketed") or match.group("bare"), None)

    def replace(match):
        label = match.group("bracketed") or match.group("bare")
        if label not in names:
            return match.group()
        name = re.sub(r"([\\`*_\[\]<>$])", r"\\\1", names[label])
        return f"“{name}”"

    raw["known_limitations"] = [_SOURCE_LABEL.sub(replace, text) for text in raw["known_limitations"]]
    raw["citation_anchors"] = [
        anchor.model_copy(update={"text": _SOURCE_LABEL.sub(replace, anchor.text)})
        for anchor in raw["citation_anchors"]
    ]
    return _SOURCE_LABEL.sub(replace, reasoning)


async def _check_scope(model_factory, req: VerifyGapRequest,
                       papers: list[tuple[FoundPaper, str | None]], verdict: str, *,
                       early_stop: bool = False, allow_title_identity: bool = False,
                       study_abstracts: dict[str, str] | None = None,
                       citation_feedback: str = "") -> dict:
    stance = "SUPPORTING" if verdict == "EVIDENCE_SUPPORTED" else "CONTRADICTING"
    named_doi = _named_doi(req)
    sources = {f"P{i}": abstract or paper.quote for i, (paper, abstract) in enumerate(papers, 1)
               if paper.stance == stance and paper.quote
               and (not named_doi or normalize_doi(paper.doi) == named_doi)}
    if named_doi and not sources:
        return {"source_id": None, "conditions": [], "searchable": True, "accepted": False}
    condition_fields = {
        "condition": {"type": "string"},
        "status": {"type": "string", "enum": ["MATCH", "MISMATCH", "UNKNOWN"]},
        "evidence": {"type": ["string", "null"]},
    }
    use_title_identity = early_stop or allow_title_identity
    if use_title_identity:
        condition_fields["evidence_kind"] = {"type": "string", "enum": ["PASSAGE", "SOURCE_IDENTITY"]}
    condition = _schema(condition_fields, ["condition", "status", "evidence"])
    schema = _schema({
        "source_id": {"type": ["string", "null"]},
        "conditions": {"type": "array", "items": condition},
        "searchable": {"type": "boolean"},
    }, ["source_id", "conditions", "searchable"])
    labels = {f"P{i}": f"P{i} [arXiv identity verified: {paper.title}]" for i, (paper, _) in enumerate(papers, 1)
              if paper.section_url}
    gap_text = f"{req.gap.title}\n{req.gap.description}"
    identity_titles = {}
    if use_title_identity:
        for i, (paper, _) in enumerate(papers, 1):
            source_id = f"P{i}"
            if not _norm(paper.title):
                continue
            abstract = (study_abstracts or {}).get(source_id, "")
            # A paper's own abstract may explicitly identify the short name used in the gap.
            aliases = re.findall(
                r"\b(?i:this paper (?:presents|introduces)|we (?:present|introduce|call(?: it)?))\s+([A-Z][A-Za-z0-9-]{2,30})\b",
                abstract,
            ) if paper.pdf_page is not None or paper.section_url else []
            named = re.search(rf"(?<!\w){re.escape(_norm(paper.title))}(?!\w)", _norm(gap_text))
            named_alias = any(re.search(rf"\b{re.escape(alias)}\s+paper\b", gap_text, re.IGNORECASE)
                              for alias in aliases)
            if named or named_alias:
                identity_titles[source_id] = paper.title
        labels.update({key: f"{key} [Bibliographic identity: {title}]" for key, title in identity_titles.items()})
    prompt = scope_prompt(gap_text, verdict,
                          "\n".join(f"- {labels.get(source_id, source_id)}: {text}" for source_id, text in sources.items()),
                          named_doi)
    if use_title_identity:
        prompt += (
            "\nIf the gap explicitly names a paper and a source has a matching Bibliographic identity label, "
            "use evidence_kind SOURCE_IDENTITY with condition exactly 'Identity of the named study' and copy the title as evidence. "
            "Do not use a title as evidence for method, scope, measurement, or result. "
            "For every other condition use evidence_kind PASSAGE and quote the body of the supplied source."
        )
    if early_stop:
        schema["properties"]["reasoning_quote"] = {"type": ["string", "null"]}
        prompt += (
            "\nThis check can end verification. Independently verify the claimed counterexample. Include a condition "
            "for the actual result or completed work that makes the exact gap claim false. Require direct evidence "
            "of that result and every applicable scope qualifier from the same experiment in one source. "
            "A proposal, future work, tool description, neighboring experiment, partial result, or unknown detail "
            "cannot close the gap. Return null or mark UNKNOWN if the text leaves reasonable doubt. "
            "If all conditions match, copy one verbatim result sentence as reasoning_quote; otherwise set it to null."
        )
    if citation_feedback:
        prompt += f"\n\n{citation_feedback}"
    check = await _tool_call(model_factory, "check_verification_scope", schema, prompt)
    source_text = _norm(sources.get(check["source_id"], ""))
    conditions = check["conditions"]
    for item in conditions:
        evidence = _norm(item["evidence"] or "")
        if item.get("evidence_kind") == "SOURCE_IDENTITY":
            matched = (use_title_identity and evidence and _norm(item["condition"]) == "identity of the named study"
                       and evidence == _norm(identity_titles.get(check["source_id"], "")))
            item["status"] = "MATCH" if matched else "UNKNOWN"
            continue
        if item["status"] == "MATCH" and (not evidence or evidence not in source_text):
            item["status"] = "UNKNOWN"
    accepted = check["source_id"] in sources and any(c.get("evidence_kind") != "SOURCE_IDENTITY" for c in conditions) and all(
        c["condition"].strip() and c["status"] == "MATCH" for c in conditions
    )
    return {**check, "accepted": accepted}


_EVIDENCE_HEADING = re.compile(
    r"\b(methods?|methodology|experimental setup|implementation|evaluation|experiments?|"
    r"results?|ablation|appendix|supplement|table)\b", re.I,
)
_MAX_PASSAGE_CHARS = 5000
_PASSAGE_BOUNDARIES = (re.compile(r"\n\s*\n"), re.compile(r"(?<=[.!?])\s+"), re.compile(r"\s+"))


def _rank_excerpts(req, focus, passages, headings=None):
    terms = set(re.findall(r"\w{3,}", _norm(focus or f"{req.gap.title} {req.gap.description}")))

    def score(index):
        text = passages[index]
        overlap = len(terms & set(re.findall(r"\w{3,}", _norm(text))))
        heading = headings[index] if headings else text[:500]
        return overlap, bool(_EVIDENCE_HEADING.search(heading or ""))

    return sorted(passages, key=score, reverse=True)[:6]


def _split_passages(text):
    start = 0
    while start < len(text):
        end = min(start + _MAX_PASSAGE_CHARS, len(text))
        if end < len(text):
            window = text[start:end]
            for boundary in _PASSAGE_BOUNDARIES:
                cut = max((match.end() for match in boundary.finditer(window)), default=0)
                if cut >= _MAX_PASSAGE_CHARS // 2:
                    end = start + cut
                    break
        passage = text[start:end]
        if passage.strip():
            yield passage
        start = end


def _select_passages(req, focus, texts, headings=None):
    chunks = [
        (source, passage)
        for source, text in enumerate(texts, 1)
        for passage in _split_passages(text)
    ]
    passages = {i: text for i, (_, text) in enumerate(chunks)}
    chunk_headings = {i: headings[source - 1] for i, (source, _) in enumerate(chunks)} if headings else None
    ranked = _rank_excerpts(req, focus, passages, chunk_headings)
    return {number: chunks[i] for number, i in enumerate(sorted(ranked), 1)}


async def _resolve_html(req: VerifyGapRequest, paper: FoundPaper) -> HtmlDocument | None:
    if re.search(r"\b(?:\d{4}\.\d{4,5}|[a-z][a-z.-]*/\d{7})v\d+\b",
                 f"{req.gap.title}\n{req.gap.description}", re.I):
        return None
    return await fetch_ar5iv(paper.doi, paper.url, paper.title)


async def _check_html(model_factory, req: VerifyGapRequest, paper: FoundPaper, focus: str,
                      document: HtmlDocument, *, progress=None) -> tuple[FoundPaper, str] | None:
    passages = _select_passages(req, focus, (section.text for section in document.sections),
                                [section.location for section in document.sections])
    if not passages:
        return None
    excerpts = "\n\n".join(f"Passage {i} (section {section}: {document.sections[section - 1].location}):\n{text}"
                          for i, (section, text) in passages.items())
    schema = _schema({
        "passage": {"type": ["integer", "null"]},
        "stance": {"type": "string", "enum": ["SUPPORTING", "CONTRADICTING", "CONTEXTUAL"]},
        "quote": {"type": ["string", "null"]},
    }, ["passage", "stance", "quote"])
    if progress:
        progress("reading_html")
    result = await _tool_call(model_factory, "read_gap_html_evidence", schema, (
        f"Gap:\n{req.gap.title}\n{req.gap.description}\n\nUnresolved conditions:\n{focus or '(see gap)'}\n\n"
        f"{excerpts}\n\nReturn a contiguous verbatim quote and its passage number. "
        "Check whether the same study actually performed the requested work and reported the scoped result. "
        "A proposal, mentioned related work or isolated method detail cannot establish a counterexample. "
        "Use CONTEXTUAL and a null quote if the passage does not establish the claim or its counterexample. "
        "Omission from these excerpts is not evidence that the paper omits a detail."
    ))
    index, quote = result["passage"], result["quote"]
    if result["stance"] == "CONTEXTUAL" or index not in passages or not quote or not _norm(quote):
        return None
    section_number, text = passages[index]
    if _norm(quote) not in _norm(text):
        return None
    section = document.sections[section_number - 1]
    checked = paper.model_copy(update={"quote": quote, "stance": result["stance"], "claim": quote,
                                       "confidence": 0, "location": section.location,
                                       "section_url": section.url, "url": document.pdf_url})
    return checked, text


async def _check_pdf(model_factory, req: VerifyGapRequest, paper: FoundPaper,
                     focus: str, *, progress=None) -> tuple[FoundPaper, str] | None:
    try:
        async with asyncio.timeout(PDF_FETCH_SECONDS):
            document = await fetch_full_text(
                paper.doi, paper.url, title=paper.title, native_pages_only=True,
                landing_pdf_timeout=25, raise_on_timeout=True, progress=progress,
            )
    except PdfFetchTimeout:
        raise
    except TimeoutError as error:
        raise PdfFetchTimeout("PDF retrieval exceeded its time budget") from error
    title = title_key(paper.title)
    if not document or not title or title not in title_key(" ".join(document.pages[:2])):
        return None
    passages = _select_passages(req, focus, document.pages)
    if not passages:
        return None
    excerpts = "\n\n".join(f"Passage {i} (PDF page {page}):\n{text}" for i, (page, text) in passages.items())
    if progress:
        progress("reading_pdf")
    schema = _schema({
        "passage": {"type": ["integer", "null"]},
        "stance": {"type": "string", "enum": ["SUPPORTING", "CONTRADICTING", "CONTEXTUAL"]},
        "quote": {"type": ["string", "null"]},
    }, ["passage", "stance", "quote"])
    prompt = (
        f"Gap:\n{req.gap.title}\n{req.gap.description}\n\nUnresolved conditions:\n{focus or '(see gap)'}\n\n"
        f"{excerpts}\n\nFind evidence that addresses the unresolved conditions and this exact gap. "
        "Look for the protocol in the methods and the corresponding completed outcome in results, tables or appendix. "
        "Only a matching completed study, not a proposal or a related result, can establish a counterexample. "
        "Return a contiguous verbatim quote and its passage number. "
        "Use CONTEXTUAL and a null quote if the passage does not establish the scoped claim or its counterexample."
    )
    result = await _tool_call(model_factory, "read_gap_pdf_evidence", schema, prompt)
    index, quote = result["passage"], result["quote"]
    if result["stance"] == "CONTEXTUAL" or index not in passages or not quote or not _norm(quote):
        return None
    page, text = passages[index]
    if _norm(quote) not in _norm(text):
        return None
    return paper.model_copy(update={"quote": quote, "pdf_page": page, "stance": result["stance"],
                                    "claim": quote, "confidence": 0}), text


NO_SEARCH_REASON = "No papers were found for the verification queries, so the gap stays unverified."
NO_RELEVANCE_REASON = "Papers were found, but the relevance filter retained none suitable for verifying this gap. The gap stays unverified."


DirectionCandidates = dict[int, tuple[DirectionItem, list[str]]]


async def _directions(
    model_factory, req: VerifyGapRequest, verdict: str, reasoning: str, *, draft: bool = False,
    papers: list[FoundPaper] | None = None, repair: DirectionCandidates | None = None,
) -> DirectionCandidates:
    sources = {
        f"E{i}": f"{item.paper_title or 'Project source'}: {item.text}"
        for i, item in enumerate(req.gap_evidence, 1) if item.evidence_id and item.text.strip()
    }
    sources.update({f"P{i}": f"{paper.title}: {paper.quote}"
                    for i, paper in enumerate(papers or [], 1) if paper.quote and paper.quote.strip()})
    direction = {"type": "object", "properties": {
        "title": {"type": "string"}, "research_question": {"type": "string"}, "rationale": {"type": "string"},
        "method": {"type": "string"}, "resources": {"type": "array", "items": {"type": "string"}},
        "contribution": {"type": "string"}, "uncertainties": {"type": "array", "items": {"type": "string"}},
        "novelty": SCORE_SCHEMA, "feasibility": SCORE_SCHEMA, "impact": SCORE_SCHEMA,
        "citation_anchors": {"type": "array", "items": _schema({
            "text": {"type": "string"}, "evidence_ids": {"type": "array", "items": {"type": "string"}},
        }, ["text", "evidence_ids"])}},
        "required": ["title", "research_question"]}
    repair_data = ""
    if repair:
        direction["properties"]["repair_index"] = {"type": "integer", "enum": list(repair)}
        direction["required"].append("repair_index")
        repair_data = json.dumps([
            {"repair_index": index, "direction": item.model_dump(exclude={"citation_anchors"}, exclude_none=True),
             "errors": errors}
            for index, (item, errors) in repair.items()
        ], ensure_ascii=False)
    schema = _schema({"directions": {"type": "array", "items": direction}}, ["directions"])
    # Validate anchors per direction so malformed citations cannot discard other proposals.
    validation_item = {**direction, "properties": {
        name: value for name, value in direction["properties"].items() if name != "citation_anchors"
    }}
    validation_schema = _schema({"directions": {"type": "array", "items": validation_item}}, ["directions"])
    prompt = directions_prompt(f"{req.gap.title}\n{req.gap.description}", verdict, reasoning,
                                existing="\n".join(d.model_dump_json() for d in req.existing_directions), draft=draft,
                                excerpts="\n".join(f"- {ref} {excerpt}" for ref, excerpt in sources.items()),
                                repair=repair_data)
    raw = await _tool_call(model_factory, "propose_research_directions", schema, prompt,
                           validation_schema=validation_schema)
    out = {}
    for index, d in enumerate(raw.get("directions", [])[:3]):
        if repair:
            index = d.get("repair_index")
            if type(index) is not int or index not in repair or index in out:
                continue
            original, _ = repair[index]
            d = {**d, "title": original.title, "research_question": original.research_question}
        novelty = _gap_score(d.get("novelty"))
        item = DirectionItem(
            title=d.get("title", ""), research_question=d.get("research_question", ""),
            rationale=d.get("rationale", ""), method=d.get("method", ""),
            resources=[r for r in d.get("resources", []) if r], contribution=d.get("contribution", ""),
            uncertainties=[u for u in d.get("uncertainties", []) if u],
            novelty=None if draft and novelty and novelty.value is not None else novelty,
            feasibility=_gap_score(d.get("feasibility")),
            impact=_gap_score(d.get("impact")),
        )
        errors: list[str] = []
        item.citation_anchors = validated_anchors(
            d.get("citation_anchors"), [item.rationale, item.method, *item.resources, item.contribution, *item.uncertainties],
            set(sources), errors=errors if sources else None,
        )
        out[index] = (item, [] if item.citation_anchors else errors)
    return out


class CounterexampleRetry(TypedDict):
    candidates: list[str]
    classified: dict[str, FoundPaper]
    feedback: str


class GraphState(TypedDict, total=False):
    req: VerifyGapRequest
    queries: list[QueryItem]        # every query generated, across rounds
    round_queries: list[QueryItem]  # the ones to search in the current round
    matches: list[tuple]            # (key, query, paper)
    match_keys: set
    no_matches_reason: str
    classified: dict                # match key -> FoundPaper
    clef_keys: list[str]
    counterexample_confirmed: bool
    checked_counterexamples: list[str]
    counterexample_retry: CounterexampleRetry | None
    rounds: int
    synthesis: dict
    verdict: str
    reasoning: str
    insufficient: bool              # drives the response (hardened)
    needs_more_search: bool
    scope_check: dict | None
    full_text_attempted: bool
    named_abstract_rechecked: bool
    full_text_evidence: dict
    direction_candidates: DirectionCandidates | None
    direction_list: list
    limitations: list[str]
    citation_repair: bool
    report_guard_pending: bool
    report_validated: bool
    guard_resume_finalize: bool
    direction_repair: bool
    direction_repaired: bool
    assessment: dict | None


class VerificationEngine:
    """Nodes of the verification graph; state keys are overwritten between steps."""

    def __init__(self, model_factory, searcher, progress=None):
        self.model_factory = model_factory
        self.searcher = searcher
        self.progress = progress
        self.parallel_openalex = settings.m6_parallel_openalex_enabled

    async def plan(self, state: GraphState) -> dict:
        if self.progress:
            self.progress("planning")
        if not state.get("rounds") and (doi := _named_doi(state["req"])):
            query = QueryItem(query=f"doi:{doi}", purpose="Look up the exact DOI in OpenAlex")
            return {"queries": [query], "round_queries": [query], "rounds": 1}
        scope = state.get("scope_check")
        follow_up = ""
        if scope and not scope["accepted"]:
            focus = "; ".join(c["condition"] for c in scope["conditions"] if c["status"] != "MATCH")
            earlier = "; ".join(q.query for q in state["queries"])
            follow_up = (f"Previous queries (do not repeat): {earlier}\n"
                         f"Find new evidence for these unresolved conditions: {focus or 'the exact gap'}")
        queries = await _generate_queries(self.model_factory, state["req"], follow_up)
        return {"queries": state.get("queries", []) + queries, "round_queries": queries,
                "rounds": state.get("rounds", 0) + 1, "assessment": None}

    async def search(self, state: GraphState) -> dict:
        if self.progress:
            self.progress("searching")
        req, matches, seen = state["req"], state.get("matches", []), state.get("match_keys", set())
        doi = _named_doi(req)
        history = state.get("queries", [])
        round_queries = state.get("round_queries", [])
        limitations = list(state.get("limitations", []))
        if doi and state["rounds"] == 1 and round_queries and round_queries[0].query == f"doi:{doi}":
            try:
                async with asyncio.timeout(8):
                    exact = await self.searcher.get(source_identifier("openalex", doi))
            except (httpx.HTTPError, TimeoutError, ValueError) as error:
                logger.warning("M6 exact DOI lookup unavailable: %s", type(error).__name__)
                exact = None
            if exact is not None and normalize_doi(exact.doi) == doi:
                key = _key(exact)
                return {"matches": [(key, round_queries[0], exact)], "match_keys": {key, _source_key(exact)},
                        "queries": history, "limitations": limitations}
            limitations.append("The direct OpenAlex lookup did not return the exact DOI; trying keyword search")
            round_queries = await _generate_queries(self.model_factory, req, f"Find the exact DOI {doi}.")
            history = history + round_queries

        # Exact-paper verification needs the named source even when the abstract is incomplete.
        use_relevance = bool(not doi and settings.m6_clef_classification_enabled
                             and settings.cloudflare_account_id and settings.cloudflare_api_token)
        depth = 20 if use_relevance else 6

        async def fetch_query(q):
            try:
                for attempt in range(2):
                    try:
                        results = await self.searcher.search(q.query, per_page=depth)
                        break
                    except Exception as error:
                        if attempt == 1 or not _is_transient_provider_error(error):
                            raise
                        logger.warning("M6 stage=search attempt=1 retrying type=%s", type(error).__name__)
                        await asyncio.sleep(0.5)
                return [(_key(paper), q, paper) for paper in results
                        if not doi or normalize_doi(paper.doi) == doi]
            except Exception as error:  # partial results remain usable, with an explicit limitation
                logger.warning("M6 stage=search code=M6_PROVIDER_UNAVAILABLE type=%s status=%s",
                               type(error).__name__, getattr(getattr(error, "response", None), "status_code", None))
                q.purpose = "Search unavailable for this query"
                return None

        if self.parallel_openalex and len(round_queries) > 1:
            slots = asyncio.Semaphore(3)

            async def fetch_with_slot(query):
                async with slots:
                    return await fetch_query(query)

            # Preserve query order for the ranked merge even when requests finish out of order.
            results_by_query = await asyncio.gather(*(fetch_with_slot(q) for q in round_queries))
        else:
            results_by_query = [await fetch_query(q) for q in round_queries]
        batches = [batch for batch in results_by_query if batch is not None]
        if not batches:
            raise VerificationError(502, "M6_PROVIDER_UNAVAILABLE", "Paper search provider unavailable")
        if len(batches) < len(round_queries):
            limitations.append("Some paper searches failed; evidence coverage is incomplete")

        # Leave room for a second search when the first synthesis finds thin evidence.
        reserved = req.max_papers // 4 if state["rounds"] < MAX_SEARCH_ROUNDS else 0
        remaining = req.max_papers - reserved - len(matches)
        def deduplicate(query_batches):
            sources = {}
            for match in chain.from_iterable(zip_longest(*query_batches)):
                if match is None:
                    continue
                _, _, paper = match
                key = _source_key(paper)
                if not key or seen.intersection({key, match[0]}):
                    continue
                priority = source_priority(paper.abstract_text, paper.source_url, paper.doi)
                if key not in sources or priority > sources[key][0]:
                    sources[key] = (priority, match)
            candidates = []
            candidate_keys = set(seen)
            for source_key, (_, match) in sources.items():
                keys = {source_key, match[0]}
                if not candidate_keys.intersection(keys):
                    candidate_keys.update(keys)
                    candidates.append(match)
            return candidates

        candidates = deduplicate(batches)
        relevance_empty = False
        if use_relevance and candidates and remaining > 0:
            labels = await filter_papers_with_clef(req, [(key, paper) for key, _, paper in candidates])
            if labels is None:
                # Recreate the pre-filter top-six pool if Clef is unavailable or incomplete.
                limitations.append("The relevance filter was unavailable; used the original search ordering")
                candidates = deduplicate([batch[:6] for batch in batches])
            else:
                # Stable sort preserves the OpenAlex round-robin order within each relevance tier.
                eligible = [match for match in candidates if labels[match[0]] in ("DIRECT", "RELATED")]
                candidates = sorted(eligible, key=lambda match: labels[match[0]] != "DIRECT")
                relevance_empty = not candidates
                if relevance_empty:
                    limitations.append("Search candidates did not pass the relevance filter")
        new = candidates[:max(remaining, 0)]
        for match in new:
            seen.update({match[0], _source_key(match[2])})
        return {"matches": matches + new, "match_keys": seen, "queries": history, "limitations": limitations,
                "no_matches_reason": NO_RELEVANCE_REASON if relevance_empty else NO_SEARCH_REASON}


    async def classify(self, state: GraphState) -> dict:
        if self.progress:
            self.progress("classifying")
        req = state["req"]
        cmap = state.get("classified", {})
        todo = [m for m in state.get("matches", []) if m[0] not in cmap]
        if todo and settings.m6_clef_classification_enabled:
            classified = await classify_papers_with_clef(req, [(key, paper) for key, _, paper in todo])
            if classified is not None:
                return {"classified": {**cmap, **classified}, "limitations": state.get("limitations", []),
                        "clef_keys": [*state.get("clef_keys", []), *classified]}
        # classification calls are independent; fire them concurrently
        results = await asyncio.gather(
            *[_classify(self.model_factory, req, paper) for _, _, paper in todo],
            return_exceptions=True)
        for (key, _, _), result in zip(todo, results):
            if isinstance(result, FoundPaper):
                cmap[key] = result
        if todo and not any(isinstance(r, FoundPaper) for r in results):
            if all(isinstance(r, VerificationError) and r.code == "M6_INVALID_OUTPUT" for r in results):
                raise VerificationError(502, "M6_INVALID_OUTPUT", "Invalid paper classifications")
            raise VerificationError(502, "M6_PROVIDER_UNAVAILABLE", "Paper classification unavailable")
        limitations = list(state.get("limitations", []))
        if any(isinstance(r, BaseException) for r in results):
            limitations.append("Some paper classifications failed; evidence coverage is incomplete")
        return {"classified": cmap, "limitations": limitations}

    def route_after_search(self, state: GraphState):
        if state.get("matches"):
            return "classify"
        req = state["req"]
        return "finish_search" if req.has_direction_drafts or req.existing_directions else "directions"

    def route_after_classify(self, state: GraphState):
        return "verify_counterexample" if self.counterexample_keys(state) else "synthesize"

    def counterexample_keys(self, state: GraphState) -> set[str]:
        unchecked = set(state.get("clef_keys", ())) - set(state.get("checked_counterexamples", ()))
        return {key for key, paper in state.get("classified", {}).items()
                if key in unchecked and paper.stance == "CONTRADICTING" and paper.quote}

    async def verify_counterexample(self, state: GraphState) -> dict:
        if (retry := state.get("counterexample_retry")) and retry["feedback"]:
            # The first verdict may expand the quote. Replay the original inputs to keep the prompt prefix.
            original = {**state, "classified": retry["classified"]}
            revised = await self._confirm_counterexample(original, set(retry["candidates"]))
            if revised is not None:
                return revised
            return {"classified": retry["classified"], "counterexample_retry": None,
                    "counterexample_confirmed": False}

        candidates = self.counterexample_keys(state)
        candidate_keys = sorted(candidates)
        update = {"checked_counterexamples": [*state.get("checked_counterexamples", []), *candidate_keys]}
        checked = await self._confirm_counterexample(state, candidates)
        if checked is None:
            return {**update, "counterexample_confirmed": False}
        retry = {"candidates": candidate_keys, "classified": state["classified"], "feedback": ""}
        return {**update, **checked, "counterexample_retry": retry}

    def route_after_counterexample(self, state: GraphState):
        return "guard_citations" if state.get("counterexample_confirmed") else "synthesize"

    async def finalize_verdict(self, state: GraphState) -> dict:
        return {**state["assessment"], "guard_resume_finalize": False}

    def route_after_finalize(self, state: GraphState):
        if not state.get("report_validated"):
            return "guard_citations"
        if state.get("counterexample_confirmed") or (state.get("clef_keys") and state.get("verdict") == "CONTRADICTED"):
            return END
        if state.get("direction_candidates") is not None:
            return "guard_citations"
        return "directions"

    async def _confirm_counterexample(self, state: GraphState, candidates: set[str]) -> dict | None:
        if self.progress:
            self.progress("confirm_counterexample")
        sources = self._source_contexts(state)
        checked = [(paper if key in candidates else paper.model_copy(update={"stance": "CONTEXTUAL"}), text)
                   for key, paper, text, _ in sources]
        retry = state.get("counterexample_retry")
        options = {"citation_feedback": retry["feedback"]} if retry and retry["feedback"] else {}
        try:
            scope = await _check_scope(
                self.model_factory, state["req"], checked, "CONTRADICTED", early_stop=True,
                study_abstracts=self._study_abstracts(sources), **options,
            )
        except VerificationError:
            return None
        if not scope["accepted"]:
            return None
        source_id = scope["source_id"]
        key, paper, text, _ = sources[int(source_id[1:]) - 1]
        if key not in candidates or not _norm(paper.quote) or _norm(paper.quote) not in _norm(text):
            return None
        excerpt = _scope_excerpt(text, paper.quote, scope["conditions"])
        reasoning = f'A paper reports a counterexample in the required scope: “{excerpt}”'
        quote = (scope.get("reasoning_quote") or "").strip()
        anchor = quote if quote and reasoning.count(quote) == 1 and quote in excerpt else reasoning
        return {"counterexample_confirmed": True, "verdict": "CONTRADICTED", "reasoning": reasoning,
                "insufficient": False, "scope_check": scope, "needs_more_search": False,
                "classified": {**state["classified"], key: paper.model_copy(update={"quote": excerpt})},
                "synthesis": {"citation_anchors": [CitationAnchor(text=anchor, evidence_ids=[source_id])],
                              "known_limitations": []}}

    async def synthesize(self, state: GraphState) -> dict:
        result = await self._assess(state)
        clef_review = bool(state.get("clef_keys")) and result["verdict"] == "NEEDS_REVIEW"
        if state.get("full_text_attempted") or (not result["insufficient"] and not clef_review):
            return result
        named_doi = _named_doi(state["req"])
        if clef_review and named_doi and not state.get("named_abstract_rechecked"):
            result = await self._recheck_named_abstract(state, result, named_doi)
            if result["verdict"] != "NEEDS_REVIEW" and not result["insufficient"]:
                return result
        if named_doi and re.search(
            r"\babstract\b", f"{state['req'].gap.title}\n{state['req'].gap.description}", re.IGNORECASE
        ):
            return result
        scope = result.get("scope_check") or {}
        conditions = scope.get("conditions", [])
        if any(item["status"] == "MISMATCH" for item in conditions):
            return result
        candidate = scope.get("source_id") or result["synthesis"].get("pdf_candidate_id")
        classified_keys = [key for key, _, _ in state["matches"] if key in state["classified"]]
        keys = {f"P{i}": key for i, key in enumerate(classified_keys, 1)}
        candidates = []
        for source_id, key in keys.items():
            paper = state["classified"][key]
            if (source_id != candidate and paper.stance != "CONTEXTUAL") or not (paper.doi or paper.url):
                continue
            if named_doi and normalize_doi(paper.doi) != named_doi:
                continue
            candidates.append((source_id, key, paper))
        candidates.sort(key=lambda item: item[0] != candidate)
        if not candidates:
            return result
        focus = "; ".join(item["condition"] for item in conditions if item["status"] == "UNKNOWN")
        semaphore = asyncio.Semaphore(3)
        limitations = list(state.get("limitations", []))

        async def read(source_id, key, paper, *, pdf):
            async with semaphore:
                try:
                    async with asyncio.timeout(PDF_CHECK_SECONDS if pdf else HTML_CHECK_SECONDS):
                        if pdf:
                            evidence = await _check_pdf(self.model_factory, state["req"], paper, focus,
                                                        progress=self.progress)
                        else:
                            if self.progress:
                                self.progress("finding_html")
                            html = await _resolve_html(state["req"], paper)
                            evidence = (await _check_html(self.model_factory, state["req"], paper, focus, html,
                                                          progress=self.progress)) if html else None
                        if evidence is None and pdf:
                            limitations.append("The targeted PDF check did not provide enough evidence to resolve the gap.")
                        return source_id, key, evidence
                except PdfFetchTimeout:
                    limitations.append("PDF retrieval timed out before a readable copy was available.")
                    return source_id, key, None
                except Exception as error:
                    logger.warning("M6 full-text %s unavailable: %s", "PDF" if pdf else "HTML",
                                   type(error).__name__)
                    limitations.append("The targeted PDF evidence check could not complete." if pdf
                                       else "The ar5iv HTML evidence check could not complete.")
                    return source_id, key, None

        async def assess_evidence(reads):
            found = [(source_id, key, evidence) for source_id, key, evidence in reads if evidence is not None]
            if not found:
                return None
            classified = {key: paper.model_copy(deep=True) for key, paper in state["classified"].items()}
            passages = dict(state.get("full_text_evidence", {}))
            for _, key, (paper, passage) in found:
                classified[key] = paper
                passages[key] = passage
            updated = {**state, "scope_check": None, "classified": classified, "full_text_evidence": passages}
            counterexamples = {key for _, key, (paper, _) in found if paper.stance == "CONTRADICTING"}
            if state.get("clef_keys") and counterexamples:
                confirmed = await self._confirm_counterexample(updated, counterexamples)
                if confirmed is not None:
                    return {**confirmed, "full_text_evidence": passages, "full_text_attempted": True}
            checked = await self._assess(updated)
            selected_sources = {source_id for source_id, _, _ in found}
            if checked["insufficient"] or (checked["scope_check"] or {}).get("source_id") not in selected_sources:
                return None
            return {**checked, "classified": updated["classified"], "full_text_evidence": passages,
                    "full_text_attempted": True}

        html_reads = await asyncio.gather(*(read(*item, pdf=False) for item in candidates))
        checked = await assess_evidence(html_reads)
        if checked is not None:
            return checked
        if any(evidence is not None for _, _, evidence in html_reads):
            limitations.append("The ar5iv HTML did not provide enough verified evidence to resolve the gap.")
        pdf_reads = await asyncio.gather(*(read(*item, pdf=True) for item in candidates))
        checked = await assess_evidence(pdf_reads)
        if checked is not None:
            return checked
        limitations.append("The targeted full-text checks did not provide enough verified evidence to resolve the gap.")
        return {**result, "full_text_attempted": True, "limitations": limitations}

    async def _recheck_named_abstract(self, state, result, named_doi):
        result = {**result, "named_abstract_rechecked": True}
        for key, _, metadata in state["matches"]:
            if key not in state["clef_keys"] or normalize_doi(metadata.doi) != named_doi or not metadata.abstract_text:
                continue
            try:
                if self.progress:
                    self.progress("recheck_named_abstract")
                paper = await _classify(self.model_factory, state["req"], metadata, recheck_named_abstract=True)
                if paper.stance != "CONTEXTUAL" and paper.quote:
                    classified = {**state["classified"], key: paper}
                    checked = await self._assess({**state, "classified": classified, "scope_check": None})
                    if checked["verdict"] != "NEEDS_REVIEW" and not checked["insufficient"]:
                        return {**checked, "classified": classified, "named_abstract_rechecked": True}
            except VerificationError:
                pass
            break
        return result

    def _source_contexts(self, state: GraphState):
        passages = state.get("full_text_evidence", {})
        sources = []
        for key, _, metadata in state["matches"]:
            if key in state["classified"]:
                abstract = (metadata.abstract_text or "") if metadata else ""
                sources.append((key, state["classified"][key], passages.get(key) or abstract, abstract))
        return sources

    @staticmethod
    def _study_abstracts(sources):
        return {f"P{i}": abstract for i, (_, _, _, abstract) in enumerate(sources, 1)}

    async def _assess(self, state: GraphState) -> dict:
        if self.progress:
            self.progress("repair_verification_citations" if state.get("citation_repair") else "assessing")
        req = state["req"]
        sources = self._source_contexts(state)
        scope_papers = [(paper, text) for _, paper, text, _ in sources]
        papers = [p for p, _ in scope_papers]
        excerpts = [p.quote for p in papers]
        texts = [text for _, text in scope_papers]
        raw = (await _synthesize(self.model_factory, req, papers, texts, citation_repair=True)
               if state.get("citation_repair") else await _synthesize(self.model_factory, req, papers, texts))
        verdict = raw.get("verdict") if raw.get("verdict") in VERDICTS else "NEEDS_REVIEW"
        if state.get("clef_keys") and verdict == "UNSUPPORTED":
            verdict = "NEEDS_REVIEW"
        insufficient = bool(raw.get("insufficient_evidence")) or not any(
            p.stance in ("SUPPORTING", "CONTRADICTING") for p in papers)
        if state.get("clef_keys") and verdict == "NEEDS_REVIEW":
            insufficient = True
        needs_more_search = bool(raw.get("insufficient_evidence"))
        reasoning = str(raw.get("reasoning_summary") or "")
        original_reasoning = reasoning
        prior_scope = state.get("scope_check") or {}
        # Citation repair uses the same evidence; keep an accepted scope unless the assessment changes.
        scope = prior_scope if (state.get("citation_repair") and verdict == state.get("verdict")
                                and not insufficient and prior_scope.get("accepted")) else None
        if not insufficient and verdict != "NEEDS_REVIEW" and scope is None:
            try:
                if self.progress:
                    self.progress("check_verification_scope")
                options = ({"allow_title_identity": True, "study_abstracts": self._study_abstracts(sources)}
                           if state.get("clef_keys") else {})
                scope = await _check_scope(self.model_factory, req, scope_papers, verdict, **options)
                if scope["accepted"]:
                    checked_paper, abstract = scope_papers[int(scope["source_id"][1:]) - 1]
                    existing_quote = _norm(checked_paper.quote or "")
                    if abstract and any(_norm(c["evidence"]) not in existing_quote for c in scope["conditions"]
                                        if c.get("evidence_kind") != "SOURCE_IDENTITY"):
                        checked_paper.quote = _scope_excerpt(abstract, checked_paper.quote, scope["conditions"])
                else:
                    insufficient = True
                    needs_more_search = scope["searchable"]
                    missing = "; ".join(c["condition"] for c in scope["conditions"] if c["status"] != "MATCH")
                    reasoning = "The cited evidence does not establish every condition of the gap."
                    if missing:
                        reasoning += f" Still to check: {missing}."
            except VerificationError:
                insufficient = True
                reasoning = "The scope check could not be completed, so the verdict remains unverified."
                raw["known_limitations"].append("The verification scope check was unavailable.")
        if insufficient:
            verdict = "NEEDS_REVIEW"
        if reasoning != original_reasoning and req.discovery_questions:
            # A failed scope check invalidates the broader verdict, not facts about the original study.
            project_findings = dict.fromkeys(
                anchor.text for anchor in _citation_anchors(raw, original_reasoning, req, excerpts, papers)
                if anchor.text in original_reasoning and all(ref.startswith("E") for ref in anchor.evidence_ids)
            )
            if project_findings:
                reasoning += "\n\n" + " ".join(project_findings)
        raw["citation_anchors"] = _citation_anchors(raw, reasoning, req, excerpts, papers)
        reasoning = _name_sources(reasoning, raw, req, scope_papers)
        return {"synthesis": raw, "verdict": verdict, "insufficient": insufficient,
                "needs_more_search": needs_more_search, "reasoning": reasoning, "scope_check": scope}

    async def prepare_assessment(self, state: GraphState) -> dict:
        if state.get("citation_repair"):
            prior = state.get("assessment") if state.get("report_guard_pending") else None
            previous_state = {**state, **prior} if prior else state
            previous = previous_state["synthesis"].get("citation_anchors", [])
            result = await self._assess(previous_state)
            repaired = result["synthesis"].get("citation_anchors", [])
            previous_basis = [(anchor.text, tuple(anchor.evidence_ids)) for anchor in previous]
            repaired_basis = [(anchor.text, tuple(anchor.evidence_ids)) for anchor in repaired]
            if (result["verdict"], result["insufficient"], result["reasoning"], repaired_basis) != (
                previous_state["verdict"], state["insufficient"], previous_state["reasoning"], previous_basis,
            ):
                result.update(direction_candidates=None, direction_repaired=False)
        else:
            result = await self.synthesize(state)
        assessment = {key: result.pop(key) for key in ("verdict", "reasoning", "synthesis")}
        return {**result, "assessment": assessment, "report_guard_pending": True, "report_validated": False}

    def route_after_synthesize(self, state: GraphState):
        contradicted = state.get("clef_keys") and state["assessment"]["verdict"] == "CONTRADICTED"
        # Another keyword search cannot add an independent source about an exact publication's contents.
        if (not state.get("citation_repair") and not contradicted and not _named_doi(state["req"])
                and state.get("needs_more_search") and state.get("rounds", 0) < MAX_SEARCH_ROUNDS):
            return "plan"  # fresh queries for a second, differently-targeted round
        return "guard_citations"

    def _report_has_sources(self, state: GraphState) -> bool:
        return any(item.evidence_id and item.text.strip() for item in state["req"].gap_evidence) or any(
            (paper.quote or "").strip() for paper in self.ordered_papers(state))

    async def guard_citations(self, state: GraphState) -> dict:
        update = {"citation_repair": False}
        counterexample_retry = state.get("counterexample_retry")
        pending = state.get("report_guard_pending", False)
        assessment = state.get("assessment") if pending else None
        report = assessment.get("synthesis") if assessment else state.get("synthesis")
        reasoning = assessment.get("reasoning", "") if assessment else state.get("reasoning", "")
        if report is not None and (pending or not state.get("report_validated")):
            if self.progress:
                self.progress("guard_verification_citations")
            papers = self.ordered_papers(state)
            raw = {**report, "citation_anchors": [
                anchor.model_dump() for anchor in report.get("citation_anchors", [])
            ]}
            anchors = _citation_anchors(raw, reasoning, state["req"], [paper.quote for paper in papers], papers)
            if self._report_has_sources(state) and not anchors:
                is_repair = state.get("citation_repair") or (counterexample_retry and counterexample_retry["feedback"])
                logger.warning("M6 stage=guard_citations code=M6_CITATION_REQUIRED attempt=%s", 2 if is_repair else 1)
                if is_repair:
                    raise VerificationError(502, "M6_CITATION_REQUIRED",
                                            "The verification report had no valid source citation after repair.")
                if counterexample_retry and state.get("counterexample_confirmed"):
                    source_id = (state.get("scope_check") or {}).get("source_id")
                    feedback = (
                        f"Validation error M6_CITATION_REQUIRED: the citation guard rejected the result "
                        f"citation for source {source_id or 'selected by the scope check'}. "
                        "If the counterexample still satisfies every condition, return the matching source_id "
                        "and copy one contiguous verbatim result sentence from that source as reasoning_quote. "
                        "If no such sentence supports the result in scope, mark the condition UNKNOWN."
                    )
                    return {"counterexample_retry": {**counterexample_retry, "feedback": feedback},
                            "counterexample_confirmed": False}
                return {"citation_repair": True, "counterexample_confirmed": False}
            if pending:
                update["assessment"] = {**assessment, "synthesis": {**report, "citation_anchors": anchors}}
                update.update(report_guard_pending=False, report_validated=True, guard_resume_finalize=True)
                return update
            update["synthesis"] = {**report, "citation_anchors": anchors}
            update["report_validated"] = True
            if counterexample_retry:
                update["counterexample_retry"] = None

        if not state.get("counterexample_confirmed"):
            update.update(self._guard_directions(state))
        return update

    def route_after_citations(self, state: GraphState):
        if (retry := state.get("counterexample_retry")) and retry["feedback"]:
            return "verify_counterexample"
        if state.get("citation_repair"):
            return "synthesize"
        if state.get("direction_repair"):
            return "directions"
        if state.get("guard_resume_finalize"):
            return "finalize_verdict"
        return END

    async def propose_directions(self, state: GraphState, *, repair: DirectionCandidates | None = None) -> DirectionCandidates:
        if self.progress:
            self.progress("repair_direction_citations" if repair is not None else "directions")
        no_matches = not state.get("matches")
        return await _directions(
            self.model_factory, state["req"], state.get("verdict", "NEEDS_REVIEW"),
            state.get("no_matches_reason", NO_SEARCH_REASON) if no_matches else state.get("reasoning", ""),
            draft=no_matches or state.get("insufficient", False), papers=self.ordered_papers(state),
            repair=repair,
        )

    async def directions(self, state: GraphState) -> dict:
        if state.get("direction_repair"):
            candidates = state["direction_candidates"]
            failed = {index: candidate for index, candidate in candidates.items() if candidate[1]}
            try:
                repairs = await self.propose_directions(state, repair=failed)
            except VerificationError:
                repairs = {}
            return {"direction_candidates": candidates | repairs, "direction_repair": False,
                    "direction_repaired": True}
        try:
            return {"direction_candidates": await self.propose_directions(state)}
        except VerificationError:
            return {"direction_candidates": {},
                    "limitations": [*state.get("limitations", []), "AI direction proposals could not be generated."]}

    def _guard_directions(self, state: GraphState) -> dict:
        candidates = state.get("direction_candidates") or {}
        if candidates and self.progress:
            self.progress("guard_direction_citations")
        failed = {index: candidate for index, candidate in candidates.items() if candidate[1]}
        if failed and not state.get("direction_repaired"):
            logger.warning("M6 stage=guard_direction_citations code=DIRECTION_CITATION_REQUIRED attempt=1 indexes=%s",
                           list(failed))
            return {"direction_repair": True}
        result = {"direction_list": [item for item, errors in candidates.values() if not errors]}
        if failed:
            logger.warning("M6 stage=guard_direction_citations code=DIRECTION_CITATION_REQUIRED attempt=2 indexes=%s",
                           sorted(failed))
            result["limitations"] = [*state.get("limitations", []),
                                     "Some directions were omitted because no source citation could be validated after repair."]
        return result

    def ordered_papers(self, state: GraphState) -> list[FoundPaper]:
        cmap = state.get("classified", {})
        return [cmap[key] for key, _, _ in state.get("matches", []) if key in cmap]

    def build_graph(self, *, compile_graph=True):
        graph = StateGraph(GraphState)
        graph.add_node("plan", self.plan)
        graph.add_node("search", self.search)
        graph.add_node("classify", self.classify)
        graph.add_node("verify_counterexample", self.verify_counterexample)
        graph.add_node("finish_search", lambda _: {})
        graph.add_node("synthesize", self.prepare_assessment)
        graph.add_node("finalize_verdict", self.finalize_verdict)
        graph.add_node("guard_citations", self.guard_citations)
        graph.add_node("directions", self.directions)
        graph.add_edge(START, "plan")
        graph.add_edge("plan", "search")
        graph.add_conditional_edges("search", self.route_after_search, ["classify", "finish_search", "directions"])
        graph.add_conditional_edges("classify", self.route_after_classify, ["verify_counterexample", "synthesize"])
        graph.add_conditional_edges("verify_counterexample", self.route_after_counterexample,
                                    ["guard_citations", "synthesize"])
        graph.add_edge("finish_search", END)
        graph.add_conditional_edges("synthesize", self.route_after_synthesize, ["plan", "guard_citations"])
        graph.add_conditional_edges("finalize_verdict", self.route_after_finalize,
                                    ["guard_citations", "directions", END])
        graph.add_conditional_edges("guard_citations", self.route_after_citations,
                                    ["verify_counterexample", "synthesize", "finalize_verdict", "directions", END])
        graph.add_edge("directions", "guard_citations")
        return graph.compile() if compile_graph else graph


async def verify_gap(
    req: VerifyGapRequest,
    *,
    model_factory=None,
    searcher=None,
    timeout_seconds: float = 240,
    progress=None,
) -> VerifyGapResponse:
    model_factory = model_factory or (lambda **kw: create_chat_model(model=settings.m6_llm_model, **kw))
    engine = VerificationEngine(model_factory, searcher or OpenAlexClient(), progress)
    clock = asyncio.get_running_loop().time
    deadline = clock() + timeout_seconds
    try:
        async with asyncio.timeout(timeout_seconds):
            state = await invoke_workflow(engine.build_graph(compile_graph=False), "m6-verification-v9", req, {"req": req},
                                          checkpoint_types=(QueryItem, PaperMetadata, FoundPaper, DirectionItem, CitationAnchor),
                                          discard_on_error=lambda error: isinstance(error, VerificationError)
                                          and error.code == "M6_CITATION_REQUIRED")
    except TimeoutError as error:
        raise VerificationError(504, "M6_TIMEOUT", "Gap verification deadline exceeded") from error

    queries = state.get("queries", [])
    papers = engine.ordered_papers(state)
    directions = await remove_duplicate_directions(
        req.existing_directions, state.get("direction_list", []), deadline - clock())
    if not papers:
        return VerifyGapResponse(
            queries=queries, verdict="NEEDS_REVIEW", insufficient_evidence=True,
            reasoning_summary=state.get("no_matches_reason", NO_SEARCH_REASON),
            known_limitations=["No retained counter-evidence search results"] + state.get("limitations", []),
            directions=directions,
            iterations=state.get("rounds", 1), stop_reason="NO_SEARCH_RESULTS",
        )

    raw = state.get("synthesis", {})
    return VerifyGapResponse(
        queries=queries,
        papers=papers,
        verdict=state.get("verdict", "NEEDS_REVIEW"),
        reasoning_summary=state.get("reasoning", ""),
        known_limitations=[s for s in raw.get("known_limitations", []) if s] + state.get("limitations", []),
        insufficient_evidence=state.get("insufficient", True),
        novelty=_gap_score(raw.get("novelty")),
        feasibility=_gap_score(raw.get("feasibility")),
        impact=_gap_score(raw.get("impact")),
        directions=directions,
        iterations=state.get("rounds", 1),
        stop_reason=("COUNTEREXAMPLE_CONFIRMED" if state.get("clef_keys") and state.get("verdict") == "CONTRADICTED"
                     else "COMPLETED"),
        citation_anchors=raw.get("citation_anchors", []),
    )
