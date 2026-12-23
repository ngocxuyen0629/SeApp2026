import asyncio
import base64
import sys
from threading import Event
from types import SimpleNamespace

import pymupdf
from processed_pdf import markdown_tables, read_pdf

from app.analysis import extraction, workflow
from app.analysis.schemas import AnalyzeRequest


def test_opt_in_selects_numeric_table_pages_and_only_keeps_original_quotes(monkeypatch):
    with pymupdf.open() as pdf:
        pdf.new_page().insert_text((40, 60), "Table 1 shows the earlier textual example.")
        page = pdf.new_page()
        page.insert_text((40, 60), "Table 2. Test accuracy")
        for y, values in enumerate([("12.30", "13.40"), ("14.50", "15.60"), ("16.70", "17.80")], 8):
            for x, value in zip([200, 270], values, strict=True):
                page.insert_text((x, y * 12), value)
        data = pdf.tobytes()

    rendered = "| Method | Test accuracy |\n| --- | --- |\n| A | 12.30 |"
    calls = []

    def markdown(doc, *, pages, page_chunks, use_ocr):
        calls.append(pages)
        assert page_chunks and not use_ocr
        return [{"metadata": {"page_number": 2}, "text": rendered,
                 "page_boxes": [{"class": "table", "pos": [0, len(rendered)]}]}]

    async def extract(header, text, *, source_label, http_client=None, repair_feedback=None):
        assert "Extracted table from PDF p. 2 (reading aid)" in text
        assert "Previously stored text" not in text
        return {"fields": {"main_findings": {"value": "A reported 12.30.", "evidence": [
            {"text": "| A | 12.30 |"}, {"text": "12.30\n13.40"},
        ]}}}

    monkeypatch.setitem(sys.modules, "pymupdf4llm", SimpleNamespace(to_markdown=markdown))
    monkeypatch.setattr(extraction, "extract_source", extract)
    plain = asyncio.run(read_pdf(data))
    assert not calls
    assert rendered not in plain.text
    result = asyncio.run(workflow.analyze_paper(AnalyzeRequest(
        title="Example", full_text="Previously stored text", read_pdf_tables=True,
        pdf_base64=base64.b64encode(data).decode(),
    )))
    assert calls == [[1]]
    assert [item.model_dump() for item in result.fields["main_findings"].evidence] == [
        {"text": "12.30\n13.40", "location": "PDF p. 2"},
    ]


def test_timeout_returns_plain_text_and_keeps_parser_slot_until_finished(monkeypatch):
    with pymupdf.open() as pdf:
        pdf.new_page().insert_text((40, 60), "Table 1. Test accuracy")
        data = pdf.tobytes()
    entered = Event()
    finish = Event()

    def read_tables(*_):
        entered.set()
        assert finish.wait(2)
        return ["Late table"]

    async def check():
        plain = await read_pdf(data)
        try:
            assert await read_pdf(data, read_pdf_tables=True, timeout=0.1) == plain
            assert entered.is_set()
            assert await read_pdf(data, read_pdf_tables=True) == plain
        finally:
            finish.set()

    monkeypatch.setattr(markdown_tables, "read_tables", read_tables)
    asyncio.run(check())
