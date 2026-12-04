"""Standalone PDF reading primitives for paper analysis and comparison."""

import re

import pymupdf

_REFERENCES = re.compile(r"\n\s*(?:\d+\.?\s*)?(references|bibliography|tài liệu tham khảo)\s*\n", re.I)


def open_pdf(pdf: bytes) -> pymupdf.Document:
    """The caller owns the lifetime of the returned document."""
    return pymupdf.open(stream=pdf, filetype="pdf")


def clean_pdf_text(text: str) -> str:
    text = re.sub(r"-\n(?=[a-z])", "", text)
    text = re.sub(r"[ \t]+", " ", text)
    matches = list(_REFERENCES.finditer(text))
    if matches and matches[-1].start() > len(text) * 0.4:
        text = text[: matches[-1].start()]
    return text.strip()


def extract_text(pdf: bytes) -> str:
    with open_pdf(pdf) as document:
        return clean_pdf_text("\n".join(page.get_text() for page in document))
