"""Paper analysis: extracts the unified research schema with Claude via forced tool use."""
import asyncio
import json
import logging
import re

from fastapi import HTTPException
from langchain_core.messages import HumanMessage, SystemMessage

from ..core.config import settings
from ..core.llm.factory import create_chat_model
from ..core.llm.structured import tool_arguments
from .fulltext import fetch_full_text
from .prompts import MERGE_PROMPT, SYSTEM_PROMPT
from .schemas import FIELDS, AnalyzeRequest, AnalyzeResponse, FieldResult

log = logging.getLogger(__name__)


def _tool_schema() -> dict:
    field = {
        "type": "object",
        "properties": {
            "value": {"type": ["string", "null"]},
            "items": {"type": "array", "items": {"type": "string"}},
            "evidence": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "text": {"type": "string"},
                        "location": {"type": ["string", "null"]},
                    },
                    "required": ["text"],
                },
            },
            "confidence": {"type": "number", "minimum": 0, "maximum": 1},
        },
        "required": ["value", "items", "evidence", "confidence"],
    }
    return {
        "type": "object",
        "properties": {
            "fields": {
                "type": "object",
                "description": " | ".join(f"{k}: {d}" for k, d in FIELDS.items()),
                "properties": {k: field for k in FIELDS},
                "required": list(FIELDS),
            },
            "confidence": {"type": "number", "minimum": 0, "maximum": 1},
        },
        "required": ["fields", "confidence"],
    }


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip().lower()


def _header(req: AnalyzeRequest) -> str:
    h = [f"Title: {req.title}"]
    if req.authors:
        h.append("Authors: " + ", ".join(req.authors))
    if req.year:
        h.append(f"Year: {req.year}")
    if req.venue:
        h.append(f"Venue: {req.venue}")
    return "\n".join(h)


def _split_chunks(text: str) -> list[str]:
    """Splits on paragraph boundaries into pieces of about chunk_chars (at most max_chunks pieces)."""
    text = text[: settings.chunk_chars * settings.max_chunks]
    if len(text) <= settings.single_pass_chars:
        return [text]
    chunks, cur = [], ""
    for para in re.split(r"\n\s*\n", text):
        if cur and len(cur) + len(para) > settings.chunk_chars:
            chunks.append(cur)
            cur = ""
        cur += para + "\n\n"
    if cur.strip():
        chunks.append(cur)
    # Paragraph boundaries can overshoot the count; fold the remainder into the last allowed chunk.
    limit = settings.max_chunks
    return chunks[: limit - 1] + ["".join(chunks[limit - 1 :])] if len(chunks) > limit else chunks


def _clamp(x: float | None) -> float | None:
    return None if x is None else max(0.0, min(1.0, float(x)))


def _clean(raw: dict, source: str) -> AnalyzeResponse:
    """Drops quotes that are not verbatim in the source so fabricated evidence never reaches the DB."""
    haystack = _norm(source)
    fields: dict[str, FieldResult] = {}
    for key in FIELDS:
        f = FieldResult.model_validate((raw.get("fields") or {}).get(key) or {})
        f.confidence = _clamp(f.confidence)
        f.evidence = [q for q in f.evidence if q.text.strip() and _norm(q.text) in haystack]
        if not (f.value or "").strip() and not any(i.strip() for i in f.items):
            f = FieldResult()
        fields[key] = f
    return AnalyzeResponse(fields=fields, confidence=_clamp(raw.get("confidence")) or 0.0)


async def _call_tool(system: str, prompt: str) -> dict:
    tool = {
        "type": "function",
        "function": {
            "name": "record_analysis",
            "description": "Record the structured extraction of the paper.",
            "parameters": _tool_schema(),
        },
    }
    try:
        model = create_chat_model(max_tokens=settings.llm_max_tokens).bind_tools(
            [tool],
            tool_choice={"type": "function", "function": {"name": "record_analysis"}},
        )
        message = await model.ainvoke([SystemMessage(content=system), HumanMessage(content=prompt)])
    except ValueError as error:
        raise HTTPException(503, str(error)) from error
    except Exception as error:
        raise HTTPException(502, f"LLM gateway error: {error}") from error
    args = tool_arguments(message, "record_analysis")
    if args is None:
        raise HTTPException(502, "LLM không trả về kết quả có cấu trúc")
    return args


async def _extract_chunked(header: str, chunks: list[str]) -> dict:
    """Map: extract each part concurrently. Reduce: one LLM call merges values; quotes are unioned."""
    n = len(chunks)
    parts = await asyncio.gather(*[
        _call_tool(
            SYSTEM_PROMPT + f"\n- This is part {i + 1} of {n} of the full text; extract only what this part reports.",
            f"{header}\n\nFull text (part {i + 1}/{n}):\n{c}")
        for i, c in enumerate(chunks)])

    def part_field(p: dict, k: str) -> dict:
        return (p.get("fields") or {}).get(k) or {}

    cands = {k: [f for f in (part_field(p, k) for p in parts) if f.get("value") or f.get("items")] for k in FIELDS}
    payload = {k: [{"value": f.get("value"), "items": f.get("items"), "confidence": f.get("confidence")}
                   for f in v] for k, v in cands.items()}
    merged = await _call_tool(MERGE_PROMPT, f"{header}\n\nCandidates per field:\n"
                              + json.dumps(payload, ensure_ascii=False))
    merged_fields = merged.setdefault("fields", {})
    for k in FIELDS:
        ranked = sorted(cands[k], key=lambda f: f.get("confidence") or 0, reverse=True)
        seen, quotes = set(), []
        for f in ranked:
            for q in f.get("evidence") or []:
                key = _norm(q.get("text", ""))
                if key and key not in seen:
                    seen.add(key)
                    quotes.append(q)
        merged_fields.setdefault(k, {})["evidence"] = quotes[:3]
    merged["confidence"] = sum(p.get("confidence") or 0 for p in parts) / n
    return merged


async def _fetch_full_text_bounded(req: AnalyzeRequest) -> str:
    """The PDF lookup and download are best effort, so a slow host only costs the fetch budget."""
    try:
        return await asyncio.wait_for(fetch_full_text(req.doi, req.source_url),
                                      settings.fulltext_fetch_timeout_seconds) or ""
    except asyncio.TimeoutError:
        log.warning("full text fetch timed out for %r", req.title)
        return ""


async def _extract_full_text(header: str, full: str) -> dict:
    chunks = _split_chunks(full)
    if len(chunks) == 1:
        return await _call_tool(SYSTEM_PROMPT, f"{header}\n\nFull text:\n{chunks[0]}")
    return await _extract_chunked(header, chunks)


async def analyze_paper(req: AnalyzeRequest) -> AnalyzeResponse:
    full = (req.full_text or "").strip()
    if not full and req.allow_full_text:
        full = await _fetch_full_text_bounded(req)
    abstract = (req.abstract_text or "").strip()
    header = _header(req)

    if full:
        try:
            raw = await asyncio.wait_for(_extract_full_text(header, full),
                                         settings.fulltext_analysis_timeout_seconds)
            out = _clean(raw, f"{req.title}\n{abstract}\n{full}")  # quotes are verified against all we sent
            out.scope = "FULL_TEXT"
            return out
        except (asyncio.TimeoutError, HTTPException) as error:
            if not abstract:
                if isinstance(error, HTTPException):
                    raise
                raise HTTPException(504, "Phân tích toàn văn bài báo quá thời gian") from error
            # A long or awkward full text must not lose the paper: the abstract still gives a usable row.
            log.warning("full text analysis failed for %r, falling back to the abstract: %s", req.title, error)

    if not abstract:  # nothing to extract from, skip the LLM call
        return AnalyzeResponse(fields={k: FieldResult() for k in FIELDS}, confidence=0.0, scope="METADATA")
    raw = await _call_tool(SYSTEM_PROMPT, f"{header}\n\nAbstract:\n{abstract}")
    out = _clean(raw, f"{req.title}\n{abstract}")
    out.scope = "ABSTRACT"
    return out
