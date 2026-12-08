"""Structured paper extraction, chunking and evidence validation."""

import asyncio
import json
import logging
import re

from fastapi import HTTPException
from langchain_core.messages import HumanMessage, SystemMessage
from openai import APIConnectionError, APITimeoutError

from ..core.config import settings
from ..core.llm.factory import create_chat_model
from ..core.llm.structured import tool_arguments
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


def build_paper_header(req: AnalyzeRequest) -> str:
    h = [f"Title: {req.title}"]
    if req.authors:
        h.append("Authors: " + ", ".join(req.authors))
    if req.year:
        h.append(f"Year: {req.year}")
    if req.venue:
        h.append(f"Venue: {req.venue}")
    return "\n".join(h)


def split_chunks(text: str) -> list[str]:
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


def validate_evidence(raw: dict, source: str, *, abstract_only: bool = False,
                      pdf_pages: list[str] | None = None, require_pdf_page: bool = False, html=None) -> AnalyzeResponse:
    """Drops quotes that are not verbatim in the source so fabricated evidence never reaches the DB."""
    haystack = _norm(source)
    pages = [_norm(page) for page in pdf_pages or ()]
    sections = [(section, _norm(section.text)) for section in html.sections] if html else []
    fields: dict[str, FieldResult] = {}
    for key in FIELDS:
        f = FieldResult.model_validate((raw.get("fields") or {}).get(key) or {})
        f.confidence = _clamp(f.confidence)
        f.evidence = [q for q in f.evidence if q.text.strip() and _norm(q.text) in haystack]
        for quote in f.evidence:
            excerpt = _norm(quote.text)
            matches = [number for number, page in enumerate(pages, 1) if excerpt in page]
            quote.location = ("Abstract" if abstract_only else f"PDF p. {matches[0]}"
                              if len(matches) == 1 else None)
            quote.section_url = quote.source_url = None
            html_matches = [section for section, text in sections if excerpt in text]
            if len(html_matches) == 1:
                section = html_matches[0]
                quote.location, quote.section_url, quote.source_url = section.location, section.url, html.pdf_url
        if require_pdf_page or html:
            f.evidence = [q for q in f.evidence if q.location is not None]
        if (html and not f.evidence) or (not (f.value or "").strip() and not any(i.strip() for i in f.items)):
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
        model = create_chat_model(model=settings.m4_llm_model, max_tokens=settings.llm_max_tokens).bind_tools(
            [tool],
            tool_choice={"type": "function", "function": {"name": "record_analysis"}},
        )
        messages = [SystemMessage(content=system), HumanMessage(content=prompt)]
        try:
            message = await model.ainvoke(messages)
        except APIConnectionError as error:
            if isinstance(error, APITimeoutError):
                raise
            log.warning("M4 model call lost its gateway connection, retrying once")
            await asyncio.sleep(0.5)
            message = await model.ainvoke(messages)
    except ValueError as error:
        raise HTTPException(503, str(error)) from error
    except Exception as error:
        raise HTTPException(502, f"LLM gateway error: {error}") from error
    args = tool_arguments(message, "record_analysis")
    if args is None:
        raise HTTPException(502, "LLM không trả về kết quả có cấu trúc")
    return args


async def extract_source(header: str, text: str, *, source_label: str) -> dict:
    return await _call_tool(SYSTEM_PROMPT, f"{header}\n\n{source_label}:\n{text}")


async def extract_chunks(header: str, chunks: list[str]) -> list[dict]:
    n = len(chunks)
    return await asyncio.gather(*[
        _call_tool(
            SYSTEM_PROMPT + f"\n- This is part {i + 1} of {n} of the full text; extract only what this part reports.",
            f"{header}\n\nFull text (part {i + 1}/{n}):\n{c}")
        for i, c in enumerate(chunks)])


async def merge_chunks(header: str, parts: list[dict]) -> dict:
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
    merged["confidence"] = sum(p.get("confidence") or 0 for p in parts) / len(parts)
    return merged
