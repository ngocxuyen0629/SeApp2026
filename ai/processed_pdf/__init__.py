"""Shared PDF reading primitives for research workflows."""

import asyncio
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path
from threading import Lock

import pymupdf

_REFERENCES = re.compile(r"\n\s*(?:\d+\.?\s*)?(references|bibliography|tài liệu tham khảo)\s*\n", re.I)
_TABLE_CAPTION = re.compile(r"(?im)^[ \t]*(?:table|tab\.)[ \t]+\d+\b")
_DOCLING_SLOT = Lock()
log = logging.getLogger(__name__)


def open_pdf(pdf: bytes) -> pymupdf.Document:
    """The caller owns the lifetime of the returned document."""
    return pymupdf.open(stream=pdf, filetype="pdf")


def clean_pdf_text(text: str) -> str:
    text = re.sub(r"-\n(?=[a-z])", "", text)
    # Extractors can emit NUL glyphs, which PostgreSQL text and JSONB reject.
    text = re.sub(r"[ \t\x00]+", " ", text)
    matches = list(_REFERENCES.finditer(text))
    if matches and matches[-1].start() > len(text) * 0.4:
        text = text[: matches[-1].start()]
    return text.strip()


@dataclass
class PdfText:
    text: str
    pages: list[str]
    archive_sha256: str | None = None
    tables_complete: bool = field(default=True, compare=False, repr=False)


def extract_pdf_text(pdf: bytes) -> PdfText:
    with open_pdf(pdf) as document:
        pages = [page.get_text() for page in document]
    return PdfText(clean_pdf_text("\n".join(pages)), [clean_pdf_text(page) for page in pages])


async def _run_docling(operation, timeout, *, reader="Docling"):
    if not _DOCLING_SLOT.acquire(blocking=False):
        return None
    try:
        pending = asyncio.get_running_loop().run_in_executor(None, operation)
    except RuntimeError:
        _DOCLING_SLOT.release()
        return None

    def release(future):
        _DOCLING_SLOT.release()
        if not future.cancelled() and (error := future.exception()) is not None:
            log.warning("%s operation failed: %s", reader, type(error).__name__)

    # The native conversion can outlive the request timeout.
    pending.add_done_callback(release)
    try:
        return await asyncio.wait_for(asyncio.shield(pending), timeout)
    except TimeoutError:
        log.warning("%s operation timed out", reader)
    except Exception:
        pass  # The completion callback logs parser errors.
    return None


async def preload_docling(models_path: Path | None) -> None:
    if models_path is None:
        return
    from .docling_tables import initialize

    await _run_docling(lambda: initialize(models_path), 45)


async def read_pdf(pdf: bytes, *, models_path: Path | None = None, timeout: float = 45,
                   read_pdf_tables: bool = False) -> PdfText:
    text = extract_pdf_text(pdf)
    if models_path is None and not read_pdf_tables:
        return text
    # shortcut: inspect up to four captioned pages; expand when table evidence needs broader coverage.
    candidates = [number for number, page in enumerate(text.pages, 1) if _TABLE_CAPTION.search(page)]
    if timeout <= 0:
        text.tables_complete = not candidates
        return text
    if read_pdf_tables and candidates:
        from .markdown_tables import read_tables

        blocks = await _run_docling(lambda: read_tables(pdf, candidates), min(timeout, 15),
                                   reader="PyMuPDF4LLM")
        remaining = 12_000
        kept = []
        for block in blocks or ():
            if len(block) + 2 <= remaining:
                kept.append(block)
                remaining -= len(block) + 2
        if kept:
            text.text = "\n\n".join([*kept, text.text])
        text.tables_complete = bool(kept)
        # Keep the native page text as the only quotable evidence in table mode.
        return text
    selected = candidates[:4]
    if not selected:
        return text

    from .docling_tables import read_tables

    conversion_budget = 25 if len(selected) == 1 else 45
    tables = await _run_docling(lambda: list(read_tables(pdf, selected, models_path)),
                                min(timeout, conversion_budget))
    if not tables:
        text.tables_complete = False
        return text

    blocks = []
    remaining = 12_000
    for number, table in tables:
        if len(table) > remaining:
            continue
        blocks.append(table)
        text.pages[number - 1] += "\n\n" + table
        remaining -= len(table) + 2
    if blocks:
        text.text = "\n\n".join([*blocks, text.text])
    text.tables_complete = bool(blocks)
    return text


def extract_text(pdf: bytes) -> str:
    return extract_pdf_text(pdf).text
