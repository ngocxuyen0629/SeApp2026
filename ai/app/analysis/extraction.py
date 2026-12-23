"""Structured paper extraction and evidence validation."""

import asyncio
import logging
import json
import re

import httpx
import tiktoken
from fastapi import HTTPException
from langchain_core.messages import HumanMessage, SystemMessage
from openai import APIConnectionError, APITimeoutError, APIStatusError

from ..core.config import settings
from ..core.llm.fallback import invoke_with_nvidia_fallback
from ..core.llm.factory import create_chat_model, use_responses_streaming
from ..core.llm.structured import decode_tool_containers, tool_arguments
from .prompts import SYSTEM_PROMPT
from .schemas import FIELDS, AnalyzeRequest, AnalyzeResponse, FieldResult
from .source_spans import MAX_FIELD_QUOTES, attach_source_quotes, make_blocks

log = logging.getLogger(__name__)
MAX_PAPER_TOKENS = 64_000


def _tool_schema() -> dict:
    field = {
        "type": "object",
        "properties": {
            "value": {"type": ["string", "null"]},
            "items": {"type": "array", "items": {"type": "string"}},
            "evidence_spans": {
                "type": "array",
                "maxItems": MAX_FIELD_QUOTES,
                "items": {
                    "type": "object",
                    "properties": {
                        "start_block": {"type": "string"},
                        "end_block": {"type": ["string", "null"]},
                        "text": {"type": "string"},
                    },
                    "required": ["start_block", "end_block", "text"],
                },
            },
            "confidence": {"type": "number", "minimum": 0, "maximum": 1},
        },
        "required": ["value", "items", "evidence_spans", "confidence"],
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
        if not f.evidence or (not (f.value or "").strip() and not any(i.strip() for i in f.items)):
            f = FieldResult()
        fields[key] = f
    return AnalyzeResponse(fields=fields, confidence=_clamp(raw.get("confidence")) or 0.0)


async def _call_tool(system: str, prompt: str, *, http_client: httpx.AsyncClient | None = None) -> dict:
    tool = {
        "type": "function",
        "function": {
            "name": "record_analysis",
            "description": "Record the structured extraction of the paper.",
            "parameters": _tool_schema(),
        },
    }
    try:
        client = create_chat_model(model=settings.m4_llm_model, max_tokens=settings.llm_max_tokens,
                                   http_async_client=http_client)
        choice = {"type": "function", "function": {"name": "record_analysis"}}
        plain = [SystemMessage(content=system), HumanMessage(content=prompt)]
        messages = plain
        options = {}
        if (settings.m4_prompt_cache_breakpoint and not use_responses_streaming(settings.m4_llm_model)
                and settings.m4_llm_model.split("/")[-1] == "gpt-6.2-sol"):
            # Only the fixed tools and instructions precede this boundary. No PDF in the cache write.
            options["prompt_cache_options"] = {"mode": "explicit"}
            messages = [SystemMessage(content=[{"type": "text", "text": system,
                                                "prompt_cache_breakpoint": {"mode": "explicit"}}]), plain[1]]
        model = client.bind_tools([tool], tool_choice=choice, **options)

        async def invoke_primary(input_messages):
            try:
                return await model.ainvoke(input_messages)
            except (APIConnectionError, APIStatusError) as error:
                if (options and isinstance(error, APIStatusError) and error.status_code in (400, 422)
                        and "prompt_cache" in str(error).lower()):
                    log.warning("M4 gateway rejected prompt cache options, retrying without them")
                    return await client.bind_tools([tool], tool_choice=choice).ainvoke(plain)
                if isinstance(error, APITimeoutError) or (isinstance(error, APIStatusError) and error.status_code != 503):
                    raise
                log.warning("M4 model call encountered a transient gateway error, retrying once")
                await asyncio.sleep(0.5)
                return await model.ainvoke(input_messages)

        message = await invoke_with_nvidia_fallback(
            invoke_primary, messages, tool=tool, max_tokens=settings.llm_max_tokens,
            fallback_timeout=65, label="M4 extraction", backup_messages=plain,
        )
    except ValueError as error:
        raise HTTPException(503, str(error)) from error
    except Exception as error:
        raise HTTPException(502, f"LLM gateway error: {error}") from error
    args = tool_arguments(message, "record_analysis")
    if args is None:
        log.warning("M4 model returned no analysis tool call (finish=%s)",
                    (getattr(message, "response_metadata", {}) or {}).get("finish_reason"))
        raise HTTPException(502, "LLM không trả về kết quả có cấu trúc")
    args = decode_tool_containers(args, tool["function"]["parameters"])
    fields = args.get("fields")
    if not isinstance(fields, dict):
        log.warning("M4 analysis tool returned invalid fields (type=%s)", type(args.get("fields")).__name__)
        raise HTTPException(502, "LLM trả về các trường phân tích không hợp lệ")
    return args


async def extract_source(header: str, text: str, *, source_label: str,
                         http_client: httpx.AsyncClient | None = None,
                         repair_feedback: dict | None = None) -> dict:
    tokens = await asyncio.to_thread(lambda: len(tiktoken.get_encoding("o200k_base").encode_ordinary(text)))
    if tokens > MAX_PAPER_TOKENS:
        raise HTTPException(413, f"This document is too large to analyze (limit: {MAX_PAPER_TOKENS:,} tokens).")
    blocks = make_blocks(text)
    numbered = "\n\n".join(f"[{block_id}] {block}" for block_id, block in blocks.items())
    prompt = f"{header}\n\n{source_label}:\n{numbered}"
    if repair_feedback:
        prompt += ("\n\nVALIDATION FEEDBACK ON YOUR PREVIOUS RESPONSE (JSON data):\n"
                   + json.dumps(repair_feedback, ensure_ascii=False)
                   + "\nRepair only the listed fields. Correct the exact errors using contiguous verbatim quotes "
                   "and valid block IDs. If a claim lacks support, revise it to match evidence or leave it empty. "
                   "Select a unique source location if required. Return the same tool schema, with other fields empty.")
    raw = await _call_tool(SYSTEM_PROMPT, prompt, http_client=http_client)
    return attach_source_quotes(raw, text, blocks, diagnostics=source_label == "Full text")


def rejected_fields(raw: dict, response: AnalyzeResponse) -> dict:
    """Feedback only for nonempty claims that lost all evidence."""
    feedback = {}
    for key, field in raw.get("fields", {}).items():
        if key not in response.fields or response.fields[key].evidence or not isinstance(field, dict):
            continue
        if not ((field.get("value") or "").strip() or any(item.strip() for item in field.get("items") or [])):
            continue
        errors = raw.get("evidence_errors", {}).get(key, [])
        if field.get("evidence"):
            errors = [*errors, {"error": "Quote failed source or unique PDF page / HTML section validation.",
                                "quotes": field["evidence"]}]
        feedback[key] = {"value": field.get("value"), "items": field.get("items"),
                         "errors": errors or [{"error": "No valid evidence span supplied."}]}
    return feedback
