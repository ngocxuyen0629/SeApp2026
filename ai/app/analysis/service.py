"""Paper analysis: extracts the unified research schema with Claude via forced tool use."""
import asyncio
import json
import re

from anthropic import APIError, AsyncAnthropic
from fastapi import HTTPException

from ..core.config import settings
from .fulltext import fetch_full_text
from .prompts import MERGE_PROMPT, SYSTEM_PROMPT
from .schemas import FIELDS, AnalyzeRequest, AnalyzeResponse, FieldResult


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


_client: AsyncAnthropic | None = None


def _get_client() -> AsyncAnthropic:
    global _client
    if _client is None:
        if not settings.anthropic_api_key:
            raise HTTPException(503, "ANTHROPIC_API_KEY chưa được cấu hình")
        _client = AsyncAnthropic(api_key=settings.anthropic_api_key, timeout=settings.llm_timeout_seconds)
    return _client


async def _call_tool(system: str, prompt: str) -> dict:
    try:
        msg = await _get_client().messages.create(
            model=settings.llm_model,
            max_tokens=settings.llm_max_tokens,
            system=system,
            tools=[{
                "name": "record_analysis",
                "description": "Record the structured extraction of the paper.",
                "input_schema": _tool_schema(),
            }],
            tool_choice={"type": "tool", "name": "record_analysis"},
            messages=[{"role": "user", "content": prompt}],
        )
    except APIError as e:
        raise HTTPException(502, f"LLM provider error: {e}") from e
    block = next((b for b in msg.content if b.type == "tool_use"), None)
    if block is None:
        raise HTTPException(502, "LLM không trả về kết quả có cấu trúc")
    return block.input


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


async def analyze_paper(req: AnalyzeRequest) -> AnalyzeResponse:
    full = (req.full_text or "").strip()
    if not full and req.allow_full_text:
        full = await fetch_full_text(req.doi, req.source_url) or ""
    abstract = (req.abstract_text or "").strip()
    scope = "FULL_TEXT" if full else "ABSTRACT" if abstract else "METADATA"
    if scope == "METADATA":  # nothing to extract from, skip the LLM call
        return AnalyzeResponse(fields={k: FieldResult() for k in FIELDS}, confidence=0.0, scope=scope)

    header = _header(req)
    source = f"{req.title}\n{abstract}\n{full}"  # quotes are verified against everything we sent
    chunks = _split_chunks(full) if full else [abstract]
    if len(chunks) == 1:
        label = "Full text" if full else "Abstract"
        raw = await _call_tool(SYSTEM_PROMPT, f"{header}\n\n{label}:\n{chunks[0]}")
    else:
        raw = await _extract_chunked(header, chunks)
    out = _clean(raw, source)
    out.scope = scope
    return out
