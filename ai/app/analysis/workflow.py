"""LangGraph orchestration for analyzing one paper."""

import asyncio
import base64
import logging
from typing import TypedDict

from fastapi import HTTPException
from langgraph.graph import END, START, StateGraph
from langsmith import tracing_context
from processed_pdf import PdfText, read_pdf
from processed_pdf.ar5iv import HtmlDocument, fetch_ar5iv
from processed_pdf.open_access import fetch_full_text

from ..core.config import settings
from ..core.fulltext_cache import lookup_document
from . import extraction
from .schemas import FIELDS, AnalyzeRequest, AnalyzeResponse, FieldResult

log = logging.getLogger(__name__)


async def _fetch_full_text_bounded(req: AnalyzeRequest) -> PdfText | None:
    """The PDF lookup and download are best effort, so a slow host only costs the fetch budget."""
    try:
        source = fetch_full_text(req.doi, req.source_url, title=req.title,
                                 read_pdf_tables=req.read_pdf_tables, retain_pdf=True)
        return await asyncio.wait_for(source, settings.fulltext_fetch_timeout_seconds)
    except asyncio.TimeoutError:
        log.warning("full text fetch timed out for %r", req.title)
        return None


class _FullTextState(TypedDict, total=False):
    header: str
    full_text: str
    chunks: list[str]
    parts: list[dict]
    raw: dict


class _AnalysisState(TypedDict, total=False):
    request: AnalyzeRequest
    header: str
    full_text: str
    pdf_pages: list[str]
    pdf_sha256: str | None
    html: HtmlDocument | None
    abstract: str
    scope: str
    raw: dict
    response: AnalyzeResponse


def _split_full_text(state: _FullTextState) -> dict:
    return {"chunks": extraction.split_chunks(state["full_text"])}


async def _extract_single(state: _FullTextState) -> dict:
    raw = await extraction.extract_source(state["header"], state["chunks"][0], source_label="Full text")
    return {"raw": raw}


async def _extract_full_text_chunks(state: _FullTextState) -> dict:
    return {"parts": await extraction.extract_chunks(state["header"], state["chunks"])}


async def _merge_full_text_chunks(state: _FullTextState) -> dict:
    return {"raw": await extraction.merge_chunks(state["header"], state["parts"])}


async def _resolve_source(state: _AnalysisState) -> dict:
    req = state["request"]
    full = (req.full_text or "").strip()
    pdf = None
    html = None
    if req.pdf_base64 is not None and (not full or req.read_pdf_tables):
        try:
            data = base64.b64decode(req.pdf_base64, validate=True)
            pdf = (await read_pdf(data, read_pdf_tables=True) if req.read_pdf_tables
                   else await read_pdf(data, models_path=settings.pdf_docling_models_path))
        except (RuntimeError, ValueError) as error:
            if not full:
                raise HTTPException(422, "Không đọc được tệp PDF đã tải lên.") from error
        if pdf and pdf.text:
            full = pdf.text
        if not full:
            raise HTTPException(422, "PDF đã tải lên không có văn bản có thể đọc được.")
    if not full and req.allow_full_text:
        cached = await lookup_document(req.doi, req.source_url)
        full = cached.analysis_text() if cached else ""
        if not full and not req.read_pdf_tables:
            html = await fetch_ar5iv(req.doi, req.source_url, req.title)
            full = html.text if html else ""
        if (not full or req.read_pdf_tables) and (pdf := await _fetch_full_text_bounded(req)):
            full = pdf.text
    header = extraction.build_paper_header(req)
    if req.read_pdf_tables:
        header += ("\nFor benchmark scores, retain the model, metric, split and reported evaluation conditions. "
                   "Use extracted tables as reading aids and quote the original PDF text as evidence.")
    return {"header": header, "full_text": full, "abstract": (req.abstract_text or "").strip(),
             "pdf_pages": pdf.pages if pdf else [], "pdf_sha256": pdf.archive_sha256 if pdf else None, "html": html}


def _source_route(state: _AnalysisState) -> str:
    if state["full_text"]:
        return "extract_full_text"
    return "extract_abstract" if state["abstract"] else "metadata"


async def _analyze_full_text(state: _AnalysisState) -> dict:
    async def analyze(text, timeout):
        return await asyncio.wait_for(
            _full_text_graph.ainvoke({"header": state["header"], "full_text": text}),
            timeout,
        )

    source = {}
    analysis_budget = settings.fulltext_analysis_timeout_seconds
    if html := state.get("html"):
        clock = asyncio.get_running_loop()
        started = clock.time()
        try:
            result = await analyze(html.text, analysis_budget / 2)
            response = extraction.validate_evidence(result["raw"], html.text, html=html)
            if any(field.evidence for field in response.fields.values()):
                response.scope = "FULL_TEXT"
                return {"response": response}
        except (asyncio.TimeoutError, HTTPException) as error:
            log.warning("ar5iv analysis failed; trying PDF: %s", type(error).__name__)
        analysis_budget -= clock.time() - started
        pdf = await _fetch_full_text_bounded(state["request"])
        if not pdf:
            return {"scope": "ABSTRACT"} if state["abstract"] else _metadata(state)
        source = {"full_text": pdf.text, "pdf_pages": pdf.pages, "pdf_sha256": pdf.archive_sha256}
    try:
        # One budget covers splitting, extraction and merging together.
        result = await analyze(source.get("full_text", state["full_text"]), analysis_budget)
        return {**source, "raw": result["raw"], "scope": "FULL_TEXT"}
    except (asyncio.TimeoutError, HTTPException) as error:
        if not state["abstract"]:
            if isinstance(error, HTTPException):
                raise
            raise HTTPException(504, "Phân tích toàn văn bài báo quá thời gian") from error
        log.warning("full text analysis failed for %r, falling back to the abstract: %s", state["request"].title, error)
        return {"scope": "ABSTRACT"}


async def _extract_abstract(state: _AnalysisState) -> dict:
    raw = await extraction.extract_source(state["header"], state["abstract"], source_label="Abstract")
    return {"raw": raw, "scope": "ABSTRACT"}


def _metadata(state: _AnalysisState) -> dict:
    return {"response": AnalyzeResponse(fields={k: FieldResult() for k in FIELDS}, confidence=0.0, scope="METADATA")}


def _validate_evidence(state: _AnalysisState) -> dict:
    abstract_only = state["scope"] == "ABSTRACT"
    source = state["abstract"] if abstract_only else state["full_text"]
    pdf_pages = [] if abstract_only else state["pdf_pages"]
    response = extraction.validate_evidence(state["raw"], source, abstract_only=abstract_only, pdf_pages=pdf_pages,
                                            require_pdf_page=bool(pdf_pages and state["request"].read_pdf_tables))
    response.scope = state["scope"]
    if not abstract_only:
        response.pdf_sha256 = state.get("pdf_sha256")
    return {"response": response}


def _build_full_text_graph():
    graph = StateGraph(_FullTextState)
    graph.add_node("split_chunks", _split_full_text)
    graph.add_node("extract_single", _extract_single)
    graph.add_node("extract_chunks", _extract_full_text_chunks)
    graph.add_node("merge_chunks", _merge_full_text_chunks)
    graph.add_edge(START, "split_chunks")
    graph.add_conditional_edges(
        "split_chunks", lambda state: "extract_single" if len(state["chunks"]) == 1 else "extract_chunks",
        ["extract_single", "extract_chunks"],
    )
    graph.add_edge("extract_single", END)
    graph.add_edge("extract_chunks", "merge_chunks")
    graph.add_edge("merge_chunks", END)
    return graph.compile()


def _build_analysis_graph():
    graph = StateGraph(_AnalysisState)
    graph.add_node("resolve_source", _resolve_source)
    graph.add_node("extract_full_text", _analyze_full_text, subgraphs=[_full_text_graph])
    graph.add_node("extract_abstract", _extract_abstract)
    graph.add_node("validate_evidence", _validate_evidence)
    graph.add_node("metadata", _metadata)
    graph.add_edge(START, "resolve_source")
    graph.add_conditional_edges("resolve_source", _source_route, ["extract_full_text", "extract_abstract", "metadata"])
    graph.add_conditional_edges(
        "extract_full_text", lambda state: END if state.get("response") else (
            "extract_abstract" if state["scope"] == "ABSTRACT" else "validate_evidence"
        ), ["extract_abstract", "validate_evidence", END],
    )
    graph.add_edge("extract_abstract", "validate_evidence")
    graph.add_edge("validate_evidence", END)
    graph.add_edge("metadata", END)
    return graph.compile()


_full_text_graph = _build_full_text_graph()
_analysis_graph = _build_analysis_graph()


async def analyze_paper(req: AnalyzeRequest) -> AnalyzeResponse:
    # Graph state holds the entire paper, including text outside the model's chunk limit.
    with tracing_context(enabled=False):
        result = await _analysis_graph.ainvoke({"request": req})
    return result["response"]
