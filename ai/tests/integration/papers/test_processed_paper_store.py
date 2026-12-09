import asyncio
import os
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import make_conninfo
from pydantic import SecretStr

from app.core import fulltext_cache, processed_paper_store
from processed_pdf import PdfText, ar5iv, open_access
from processed_pdf.archive import archived_pdf_path


@pytest.fixture
def processed_papers_db(monkeypatch):
    dsn = os.getenv("TEST_PROCESSED_PAPERS_DB_DSN")
    if not dsn:
        pytest.skip("Set TEST_PROCESSED_PAPERS_DB_DSN to run PostgreSQL store tests")
    schema = sql.Identifier(f"test_paper_store_{uuid4().hex}")
    migration = Path(__file__).resolve().parents[4] / (
        "backend/src/main/resources/db/migration/V26__processed_papers.sql"
    )
    with psycopg.connect(dsn, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE SCHEMA {}").format(schema))
        try:
            test_dsn = make_conninfo(dsn, options=f"-c search_path={schema.as_string()}")
            with psycopg.connect(test_dsn) as db:
                db.execute(migration.read_text(encoding="utf-8"))
            monkeypatch.setattr(processed_paper_store.settings, "processed_papers_db_dsn", SecretStr(test_dsn))
            yield test_dsn
        finally:
            admin.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(schema))


def test_stores_and_reuses_html_sections_and_pdf_pages(monkeypatch, tmp_path, caplog, processed_papers_db):
    db_path = tmp_path / "fulltext.sqlite"
    db_path.touch()
    settings = processed_paper_store.settings
    monkeypatch.setattr(settings, "fulltext_cache_path", db_path)
    monkeypatch.setattr(settings, "fulltext_cache_ttl_seconds", 60)
    monkeypatch.setattr(settings, "m4_arxiv_fallback", True)
    monkeypatch.setattr(settings, "pdf_docling_models_path", None)
    identifier = "2105.15203"
    title = "Example paper"
    source = f"https://arxiv.org/abs/{identifier}"
    section_text = "The HTML result."
    page = f"{title}. " + "The result on the PDF page. " * 100
    downloads = []
    parses = []

    async def download_html(identifier):
        downloads.append(("html", identifier))
        return f"""<title>[{identifier}] {title}</title>
            <section id="S1" class="ltx_section"><h2>Results</h2><p>{section_text}</p></section>""".encode()

    async def no_openalex_locations(*args):
        return [], [], None

    async def download_pdf(identifier):
        downloads.append(("pdf", identifier))
        return f"https://arxiv.org/pdf/{identifier}", b"%PDF-1.7"

    async def parse_pdf(data, *, read_pdf_tables, **kwargs):
        parses.append(read_pdf_tables)
        return PdfText(page, [page], tables_complete=not read_pdf_tables)

    monkeypatch.setattr(ar5iv, "_download_html", download_html)
    monkeypatch.setattr(open_access, "_openalex_locations", no_openalex_locations)
    monkeypatch.setattr(open_access, "_fetch_arxiv", download_pdf)
    monkeypatch.setattr(open_access, "read_pdf", parse_pdf)

    async def exercise():
        html = await ar5iv.fetch_ar5iv(None, source, title)
        assert await fulltext_cache.lookup_document(None, source) is None
        assert "Full-text cache lookup skipped" not in caplog.text
        assert await ar5iv.fetch_ar5iv(None, source, title) == html
        assert await ar5iv.fetch_ar5iv(None, f"{source}v2", title) is None
        assert html.sections[0].url.endswith("#S1")

        # Native evidence can reuse a retained parse, but Analyze must refetch if its archive is missing.
        pdf = await open_access.fetch_full_text(None, source, title=title, retain_pdf=True)
        assert pdf.archive_sha256
        assert await open_access.fetch_full_text(None, source, title=title, retain_pdf=True) == pdf
        assert (await open_access.fetch_full_text(None, source, title=title, native_pages_only=True)).pages == [page]
        assert downloads == [("html", identifier), ("pdf", identifier)]

        archived_pdf_path(pdf.archive_sha256).unlink()
        assert (await open_access.fetch_full_text(None, source, title=title, retain_pdf=True)).archive_sha256
        assert archived_pdf_path(pdf.archive_sha256).is_file()
        await open_access.fetch_full_text(None, f"{source}v2", title=title)

        # A table reader can time out and return page text; that does not fulfill later table requests.
        await open_access.fetch_full_text(None, source, title=title, read_pdf_tables=True)
        await open_access.fetch_full_text(None, source, title=title, read_pdf_tables=True)
        assert parses == [False, False, False, True, True]

    asyncio.run(exercise())

    with psycopg.connect(processed_papers_db) as db:
        rows = db.execute(
            "SELECT source_type, content FROM processed_papers WHERE paper_key = %s AND reusable",
            (f"arxiv:{identifier}",),
        ).fetchall()
    sources = dict(rows)
    assert sources["html"]["sections"][0]["text"] == section_text
    assert sources["pdf"]["pages"] == [page]


def test_expired_source_stays_in_store_but_is_not_reused(monkeypatch, processed_papers_db):
    monkeypatch.setattr(processed_paper_store.settings, "fulltext_cache_ttl_seconds", 60)

    async def exercise():
        payload = {"sections": [{"text": "Results"}]}
        await processed_paper_store.save_source("arxiv:2105.15203", "html", "one", "https://example.org", payload)
        assert await processed_paper_store.load_source("html", "one") == payload
        with psycopg.connect(processed_papers_db) as db:
            db.execute("UPDATE processed_papers SET parsed_at = now() - interval '61 seconds'")
        assert await processed_paper_store.load_source("html", "one") is None

    asyncio.run(exercise())
    with psycopg.connect(processed_papers_db) as db:
        assert db.execute("SELECT count(*) FROM processed_papers").fetchone() == (1,)
