"""Resolve model-selected spans against the original extracted paper text."""

import re

MAX_FIELD_QUOTES = 3
_BLOCK_CHARS = 320
_MAX_QUOTE_CHARS = 2 * _BLOCK_CHARS


def make_blocks(text: str) -> dict[str, str]:
    blocks = []
    for paragraph in re.split(r"\n\s*\n", text):
        paragraph = paragraph.strip()
        while len(paragraph) > _BLOCK_CHARS:
            window = paragraph[:_BLOCK_CHARS + 1]
            end = max(window.rfind(". "), window.rfind("\n"), window.rfind("; "))
            if end >= 180:
                end += 1
            else:
                end = window.rfind(" ")
                if end <= 0:
                    next_space = re.search(r"\s", paragraph[_BLOCK_CHARS:])
                    end = _BLOCK_CHARS + next_space.start() if next_space else len(paragraph)
            blocks.append(paragraph[:end].strip())
            paragraph = paragraph[end:].strip()
        if paragraph:
            blocks.append(paragraph)
    return {f"B{index:04d}": block for index, block in enumerate(blocks, start=1)}


def _match_span(text: str, span: dict, positions: dict[str, tuple[int, int, int]]) -> str | None:
    start_id, end_id, quote = span.get("start_block"), span.get("end_block"), span.get("text")
    end_id = start_id if end_id is None else end_id
    if not isinstance(start_id, str) or not isinstance(end_id, str) or not isinstance(quote, str):
        return None
    quote = quote.strip()
    if start_id not in positions or end_id not in positions or not (0 < len(quote) <= _MAX_QUOTE_CHARS):
        return None
    first, start, _ = positions[start_id]
    last, _, end = positions[end_id]
    if last - first not in (0, 1):
        return None

    pattern = r"\s+".join(re.escape(word) for word in quote.split())
    # A partial numeric token such as 83.5 inside 83.58 is not a quote.
    if quote[0].isalnum():
        pattern = r"(?<!\w)" + pattern
        if quote[0].isdigit():
            pattern = r"(?<!\d[.,])" + pattern
    if quote[-1].isalnum():
        pattern += r"(?!\w)"
        if quote[-1].isdigit():
            pattern += r"(?![.,]\d)"
    match = re.search(pattern, text[start:end], re.IGNORECASE)
    return match.group() if match else None


def _span_error(span: dict, positions: dict[str, tuple[int, int, int]]) -> str:
    if not isinstance(span, dict):
        return "Evidence span is not an object."
    first, last = span.get("start_block"), span.get("end_block")
    last = first if last is None else last
    if not isinstance(first, str) or not isinstance(last, str) or first not in positions or last not in positions:
        return "Unknown or invalid block ID."
    if positions[last][0] - positions[first][0] not in (0, 1):
        return "End block must be the start block or immediately following block."
    quote = span.get("text")
    if not isinstance(quote, str) or not 0 < len(quote.strip()) <= _MAX_QUOTE_CHARS:
        return "Quote must be between 1 and 640 characters."
    return "Quote is not a contiguous verbatim excerpt in the specified blocks, including word and numeric boundaries."


def attach_source_quotes(raw: dict, text: str, blocks: dict[str, str], *, diagnostics: bool = False) -> dict:
    positions = {}
    cursor = 0
    for index, (block_id, block) in enumerate(blocks.items()):
        start = text.index(block, cursor)
        cursor = start + len(block)
        positions[block_id] = (index, start, cursor)

    errors = {}
    for key, field in (raw.get("fields") or {}).items():
        if not isinstance(field, dict):
            continue
        spans = field.pop("evidence_spans", [])
        quotes = {}
        rejected = []
        if isinstance(spans, list):
            for span in spans:
                if isinstance(span, dict) and (quote := _match_span(text, span, positions)):
                    quotes.setdefault(quote, None)
                elif diagnostics:
                    rejected.append({"span": span, "error": _span_error(span, positions)})
        if diagnostics:
            errors[key] = rejected or ([] if quotes else [{"error": "No evidence span supplied."}])
        field["evidence"] = [{"text": quote} for quote in list(quotes)[:MAX_FIELD_QUOTES]]
    if diagnostics:
        raw["evidence_errors"] = errors
    return raw
