"""LangGraph orchestration for analyzing one paper."""

import asyncio
import base64
import logging
from time import time
from dataclasses import dataclass
from typing import Callable, TypedDict

import httpx
from fastapi import HTTPException
from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from langsmith import tracing_context
from pydantic import ValidationError
from processed_pdf import PdfText, read_pdf
from processed_pdf.ar5iv import HtmlDocument, HtmlSection, fetch_ar5iv
from processed_pdf.open_access import fetch_full_text

from ..core.config import settings
from ..core.fulltext_cache import lookup_document
from ..core.workflow_checkpoint import invoke_workflow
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
    repair_feedback: dict
    repair_attempted: bool
    analysis_deadline: float


@dataclass
class _AnalysisContext:
    progress: Callable[[str], None] | None
    http_client: httpx.AsyncClient | None


def _report(runtime: Runtime[_AnalysisContext] | None, phase: str):
    if runtime and runtime.context and runtime.context.progress:
        runtime.context.progress(phase)


async def _resolve_source(state: _AnalysisState, runtime: Runtime[_AnalysisContext] = None) -> dict:
    _report(runtime, "resolve_source")
    req = state["request"]
    full = (req.full_text or "").strip()
    pdf = None
    html = None
    if req.pdf_base64 is not None and (not full or req.read_pdf_tables):
        _report(runtime, "parse_attached_pdf")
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
            _report(runtime, "finding_html")
            html = await fetch_ar5iv(req.doi, req.source_url, req.title)
            full = html.text if html else ""
        if not full or req.read_pdf_tables:
            _report(runtime, "finding_pdf")
            if pdf := await _fetch_full_text_bounded(req):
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


async def _analyze_full_text(state: _AnalysisState, runtime: Runtime[_AnalysisContext]) -> dict:
    _report(runtime, "extract_full_text")
    feedback = state.get("repair_feedback")
    deadline = state.get("analysis_deadline") or (time() + settings.fulltext_analysis_timeout_seconds)
    try:
        remaining = deadline - time()
        if remaining <= 0:
            raise asyncio.TimeoutError()
        raw = await asyncio.wait_for(
            extraction.extract_source(state["header"], state["full_text"], source_label="Full text",
                                      http_client=runtime.context.http_client if runtime.context else None,
                                      repair_feedback=feedback),
            remaining,
        )
        return {"raw": raw, "scope": "FULL_TEXT", "analysis_deadline": deadline,
                "repair_attempted": bool(feedback)}
    except (asyncio.TimeoutError, HTTPException) as error:
        if feedback:
            log.warning("Full-text evidence repair failed for %r: %s", state["request"].title, error)
            return {"repair_attempted": True}
        if isinstance(error, HTTPException) and error.status_code == 413:
            raise
        if not state["abstract"]:
            if isinstance(error, HTTPException):
                raise
            raise HTTPException(504, "Phân tích toàn văn bài báo quá thời gian") from error
        log.warning("full text analysis failed for %r, falling back to the abstract: %s", state["request"].title, error)
        return {"scope": "ABSTRACT"}


async def _extract_abstract(state: _AnalysisState, runtime: Runtime[_AnalysisContext]) -> dict:
    _report(runtime, "extract_abstract")
    raw = await extraction.extract_source(state["header"], state["abstract"], source_label="Abstract",
                                          http_client=runtime.context.http_client if runtime.context else None)
    return {"raw": raw, "scope": "ABSTRACT"}


def _metadata(state: _AnalysisState, runtime: Runtime[_AnalysisContext]) -> dict:
    _report(runtime, "metadata_only")
    return {"response": AnalyzeResponse(fields={k: FieldResult() for k in FIELDS}, confidence=0.0, scope="METADATA")}


def _validate_evidence(state: _AnalysisState) -> dict:
    abstract_only = state["scope"] == "ABSTRACT"
    source = state["abstract"] if abstract_only else state["full_text"]
    pdf_pages = [] if abstract_only else state["pdf_pages"]
    html = None if abstract_only else state.get("html")
    try:
        response = extraction.validate_evidence(state["raw"], source, abstract_only=abstract_only, pdf_pages=pdf_pages,
                                                require_pdf_page=bool(pdf_pages and state["request"].read_pdf_tables),
                                                html=html)
    except ValidationError:
        if not abstract_only and state.get("repair_attempted"):
            log.warning("Full-text evidence repair returned invalid structured fields")
            return {"repair_feedback": {}}
        raise
    response.scope = state["scope"]
    if not abstract_only:
        response.pdf_sha256 = state.get("pdf_sha256")
    if abstract_only:
        return {"response": response, "repair_feedback": {}}
    if state.get("repair_attempted"):
        baseline = state["response"].model_copy(deep=True)
        for key in state["repair_feedback"]:
            if response.fields[key].evidence:
                baseline.fields[key] = response.fields[key]
        return {"response": baseline, "repair_feedback": {}}
    feedback = extraction.rejected_fields(state["raw"], response)
    return {"response": response, "repair_feedback": feedback}


def _validation_route(state: _AnalysisState) -> str:
    if (state.get("repair_feedback") and not state.get("repair_attempted")
            and state.get("analysis_deadline", 0) > time()):
        return "extract_full_text"
    if state["scope"] == "FULL_TEXT" and state.get("html") and not any(
            field.evidence for field in state["response"].fields.values()):
        return "extract_abstract" if state["abstract"] else "metadata"
    return END


async def _validate_node(state: _AnalysisState, runtime: Runtime[_AnalysisContext]) -> dict:
    _report(runtime, "validate_evidence")
    return _validate_evidence(state)


def _build_analysis_graph():
    graph = StateGraph(_AnalysisState)
    graph.add_node("resolve_source", _resolve_source)
    graph.add_node("extract_full_text", _analyze_full_text)
    graph.add_node("extract_abstract", _extract_abstract)
    graph.add_node("validate_evidence", _validate_node)
    graph.add_node("metadata", _metadata)
    graph.add_edge(START, "resolve_source")
    graph.add_conditional_edges("resolve_source", _source_route, ["extract_full_text", "extract_abstract", "metadata"])
    graph.add_conditional_edges(
        "extract_full_text", lambda state: "extract_abstract" if state["scope"] == "ABSTRACT" else "validate_evidence",
        ["extract_abstract", "validate_evidence"],
    )
    graph.add_edge("extract_abstract", "validate_evidence")
    graph.add_conditional_edges("validate_evidence", _validation_route, ["extract_full_text", "extract_abstract", "metadata", END])
    graph.add_edge("metadata", END)
    return graph


_analysis_graph = _build_analysis_graph()


async def analyze_paper(req: AnalyzeRequest, progress: Callable[[str], None] | None = None, *,
                        http_client: httpx.AsyncClient | None = None) -> AnalyzeResponse:
    with tracing_context(enabled=False):
        result = await invoke_workflow(_analysis_graph, "m4-analysis-v2", req, {"request": req},
                                       context=_AnalysisContext(progress, http_client),
                                       checkpoint_types=(AnalyzeResponse, HtmlDocument, HtmlSection))
    return result["response"]
