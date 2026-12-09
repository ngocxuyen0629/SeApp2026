"""Read only numeric table candidate pages using local PyMuPDF4LLM Layout."""

from collections import Counter, defaultdict
from itertools import islice
import re

from . import open_pdf

_NUMBER = re.compile(r"[+−-]?\d+(?:[.,]\d+)?%?")


def _has_numeric_table_rows(page):
    rows = defaultdict(list)
    for _, top, right, _, word, *_ in page.get_text("words"):
        if _NUMBER.fullmatch(word):
            rows[round(top / 4)].append(right)
    columns = Counter()
    for row in rows.values():
        if len(row) >= 2 and max(row) - min(row) >= 20:
            columns.update({round(x / 6) for x in row})
    return sum(count >= 3 for count in columns.values()) >= 2


def read_tables(pdf, candidates):
    with open_pdf(pdf) as doc:
        # shortcut: scan the first 12 caption candidates for aligned numeric rows; revise with broader table evals.
        selected = list(islice((page - 1 for page in candidates[:12] if _has_numeric_table_rows(doc[page - 1])), 4))
        if not selected:
            return []
        import pymupdf4llm

        chunks = pymupdf4llm.to_markdown(doc, pages=selected, page_chunks=True, use_ocr=False)
    tables = []
    for index, chunk in zip(selected, chunks, strict=True):
        page = index + 1
        if chunk["metadata"]["page_number"] != page:
            raise ValueError("Markdown reader returned an unexpected page")
        for box in chunk["page_boxes"]:
            if box["class"] == "table":
                start, end = box["pos"]
                if text := chunk["text"][start:end].strip():
                    tables.append(f"Extracted table from PDF p. {page} (reading aid)\n\n{text}")
    return tables
