import asyncio
import base64
from threading import Event
from types import SimpleNamespace

from fastapi.testclient import TestClient
from processed_pdf import docling_tables, read_pdf
import pymupdf
import pytest

from app.analysis import extraction, workflow
from app.analysis.schemas import AnalyzeRequest
from app.core.config import settings
from app.main import app


def sample_pdf():
    with pymupdf.open() as document:
        document.new_page().insert_text((40, 60), "Introduction")
        document.new_page().insert_text((40, 60), "Table 1. Cityscapes results")
        return document.tobytes()


def test_uploaded_pdf_table_quote_retains_original_page(monkeypatch, tmp_path):
    row = "Example | 85.14 | 83.58"

    def read_tables(pdf, selected, models_path):
        assert selected == [2]
        assert models_path == tmp_path
        yield 2, f"Table 1. Cityscapes results\nMethod | Validation | Test\n{row}"

    async def extract(header, text, *, source_label, http_client=None, repair_feedback=None):
        assert f"Method | Validation | Test\n{row}" in text
        return {"fields": {"main_findings": {"value": "Example scored 83.58 on test.",
                                             "evidence": [{"text": row}]}}}

    monkeypatch.setattr(settings, "pdf_docling_models_path", tmp_path)
    monkeypatch.setattr(docling_tables, "read_tables", read_tables)
    monkeypatch.setattr(extraction, "extract_source", extract)
    result = asyncio.run(workflow.analyze_paper(AnalyzeRequest(
        title="Cityscapes example", pdf_base64=base64.b64encode(sample_pdf()).decode()
    )))
    assert result.scope == "FULL_TEXT"
    assert result.fields["main_findings"].evidence[0].location == "PDF p. 2"


def test_docling_failure_preserves_plain_text(monkeypatch, tmp_path):
    def unavailable(*args):
        raise ImportError("Docling unavailable")

    monkeypatch.setattr(docling_tables, "read_tables", unavailable)
    pdf = sample_pdf()
    assert asyncio.run(read_pdf(pdf, models_path=tmp_path)) == asyncio.run(read_pdf(pdf))


def test_startup_preloads_configured_docling_pipeline_once(monkeypatch, tmp_path):
    initialized = []
    monkeypatch.setattr(settings, "pdf_docling_models_path", tmp_path)
    monkeypatch.setattr(docling_tables, "initialize", initialized.append)

    with TestClient(app) as client:
        assert initialized == [tmp_path]
        assert client.get("/health").status_code == 200
        assert client.get("/health").status_code == 200
    assert initialized == [tmp_path]


@pytest.mark.parametrize(("separator", "extra_label", "expected"), [
    (False, False, "140M"),
    (True, False, ""),
    (False, True, ""),
])
def test_docling_restores_size_only_within_a_single_source_group(separator, extra_label, expected):
    rows = [
        ["Size", "Model", "Score"],
        ["", "Transformer", "1.68"],
        ["140M", "Loop Transformer", "2.50"],
        ["140M", "MoTA", "1.84"],
    ]
    cells = [
        SimpleNamespace(start_col_offset_idx=1, start_row_offset_idx=1, row_span=1, row_header=True,
                        bbox=SimpleNamespace(l=80, r=130, t=90, b=99, coord_origin="TOPLEFT")),
        SimpleNamespace(start_col_offset_idx=1, start_row_offset_idx=3, row_span=1, row_header=True,
                        bbox=SimpleNamespace(l=80, r=130, t=121, b=130, coord_origin="TOPLEFT")),
        SimpleNamespace(start_col_offset_idx=0, start_row_offset_idx=2, end_row_offset_idx=4,
                        row_span=2, row_header=True,
                        bbox=SimpleNamespace(l=40, r=65, t=103, b=115, coord_origin="TOPLEFT")),
    ]
    with pymupdf.open() as document:
        page = document.new_page()
        page.insert_text((40, 112), "140M")
        page.draw_line((40, 85), (160, 85))
        page.draw_line((40, 135), (160, 135))
        if separator:
            page.draw_line((40, 101), (160, 101))
        if extra_label:
            page.insert_text((40, 98), "70M")

        docling_tables._restore_size_labels(rows, cells, page)

    assert rows[1] == [expected, "Transformer", "1.68"]


def test_timeout_does_not_admit_another_parser_while_conversion_runs(monkeypatch, tmp_path):
    release = Event()
    calls = []

    def slow_reader(*args):
        calls.append(args)
        release.wait()
        return []

    async def run():
        try:
            assert await read_pdf(pdf, models_path=tmp_path, timeout=0.02) == plain
            assert await read_pdf(pdf, models_path=tmp_path, timeout=0.02) == plain
        finally:
            release.set()

    monkeypatch.setattr(docling_tables, "read_tables", slow_reader)
    pdf = sample_pdf()
    plain = asyncio.run(read_pdf(pdf))
    asyncio.run(run())
    assert len(calls) == 1
