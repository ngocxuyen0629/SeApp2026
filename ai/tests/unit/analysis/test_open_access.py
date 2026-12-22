import asyncio
import base64
from hashlib import sha256

import httpx
import pymupdf
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from processed_pdf import PdfText, clean_pdf_text, open_access
from pydantic import SecretStr

from app.analysis import workflow
from app.analysis.schemas import AnalyzeRequest
from app.main import app


def test_pdf_text_replaces_nul_glyphs_without_joining_words():
    assert clean_pdf_text("pixel\x00accuracy \x00\t score\nnext") == "pixel accuracy score\nnext"


def mock_downloads(monkeypatch, handler):
    client = httpx.AsyncClient
    monkeypatch.setattr(open_access.httpx, "AsyncClient",
                        lambda **kwargs: client(transport=httpx.MockTransport(handler), **kwargs))
    monkeypatch.setattr(open_access, "is_public_http_url", lambda url: "private.test" not in url)


def test_fetched_pdf_is_archived_byte_for_byte_and_served_only_with_service_key(monkeypatch, tmp_path):
    payload = b"%PDF- exact file from the source"
    monkeypatch.setattr(open_access.settings, "fulltext_cache_path", tmp_path / "fulltext.sqlite")
    monkeypatch.setattr(open_access.settings, "clarification_service_key", SecretStr("test-key"))
    mock_downloads(monkeypatch, lambda request: httpx.Response(200, content=payload))

    async def read(pdf, **kwargs):
        return PdfText("full paper " * 300, ["Example title"])

    monkeypatch.setattr(open_access, "read_pdf", read)
    result = asyncio.run(open_access.fetch_full_text(None, "https://publisher.test/paper.pdf", retain_pdf=True))
    assert result and result.archive_sha256 == sha256(payload).hexdigest()

    with TestClient(app) as api:
        path = f"/api/v1/papers/citation-pdfs/{result.archive_sha256}/file"
        assert api.get(path).status_code == 401
        response = api.get(path, headers={"X-Service-Key": "test-key"})
        assert response.status_code == 200 and response.content == payload
        assert api.get("/api/v1/papers/citation-pdfs/invalid/file", headers={"X-Service-Key": "test-key"}).status_code == 422


def test_openalex_tries_another_pdf_before_the_publisher_page(monkeypatch):
    requested = []
    monkeypatch.setattr(open_access.settings, "openalex_api_key", SecretStr("test-key"))

    def respond(request):
        requested.append(request.url.path)
        if request.url.path.startswith("/works/"):
            return httpx.Response(200, json={
                "id": "https://openalex.org/W123",
                "doi": "https://doi.org/10.1234/example",
                "content_urls": {"pdf": "https://content.openalex.org/works/W123.pdf"},
                "best_oa_location": {"pdf_url": "https://publisher.test/first.pdf",
                                     "landing_page_url": "https://publisher.test/article"},
                "open_access": {"oa_url": "https://repository.test/second.pdf"},
            })
        if request.url.path == "/first.pdf":
            return httpx.Response(200, text="<html>Publisher</html>")
        assert request.url.path == "/second.pdf"
        return httpx.Response(200, content=b"%PDF- valid")

    async def read(pdf, **kwargs):
        assert pdf == b"%PDF- valid"
        return PdfText("full paper " * 300, ["full paper"])

    mock_downloads(monkeypatch, respond)
    monkeypatch.setattr(open_access, "read_pdf", read)
    result = asyncio.run(open_access.fetch_full_text("10.1234/example", None, title="full paper"))
    assert result and result.pages == ["full paper"]
    assert requested[1:] == ["/first.pdf", "/second.pdf"]


def test_landing_pdf_gets_its_own_budget_after_cached_download_times_out(monkeypatch):
    monkeypatch.setattr(open_access, "_PDF_ATTEMPT_SECONDS", 0.05)
    monkeypatch.setattr(open_access.settings, "openalex_api_key", SecretStr("test-key"))
    article = "https://publisher.test/article"

    class SlowPdf(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"%PDF-"
            await asyncio.sleep(0.1)
            yield b" publisher"

    async def respond(request):
        if request.url.path.startswith("/works/doi:"):
            return httpx.Response(200, json={
                "id": "https://openalex.org/W123",
                "doi": "https://doi.org/10.1234/example",
                "content_urls": {"pdf": "https://content.openalex.org/works/W123.pdf"},
            })
        if request.url.host == "content.openalex.org":
            await asyncio.Event().wait()
        if request.url.path == "/article":
            return httpx.Response(200, headers={"Content-Type": "text/html"}, text='<a href="/paper.pdf">Paper</a>')
        assert request.url.path == "/paper.pdf"
        return httpx.Response(200, stream=SlowPdf())

    async def read(pdf, **kwargs):
        assert pdf == b"%PDF- publisher"
        return PdfText("Example title " * 300, ["Example title"])

    mock_downloads(monkeypatch, respond)
    monkeypatch.setattr(open_access, "read_pdf", read)

    with pytest.raises(open_access.PdfFetchTimeout):
        asyncio.run(open_access.fetch_full_text("10.1234/example", article, title="Example title",
                                               raise_on_timeout=True))
    phases = []
    result = asyncio.run(open_access.fetch_full_text("10.1234/example", article, title="Example title",
                                                    landing_pdf_timeout=0.05, raise_on_timeout=True,
                                                    progress=phases.append))
    assert result and result.pages == ["Example title"]
    assert phases == ["finding_pdf", "finding_pdf", "finding_pdf", "downloading_pdf"]


@pytest.mark.parametrize("cached_result", [
    "available", "quota", "wrong_title", "wrong_doi", "untrusted_url", "no_key", "slow_publisher", "slow_links",
])
def test_cached_openalex_pdf_is_attempted_before_landing_page(monkeypatch, cached_result):
    from unittest.mock import AsyncMock

    load = AsyncMock(return_value=None)
    save = AsyncMock()
    monkeypatch.setattr(open_access, "load_source", load)
    monkeypatch.setattr(open_access, "save_source", save)
    monkeypatch.setattr(open_access, "archive_pdf", lambda _: "a" * 64)
    monkeypatch.setattr(open_access.settings, "processed_papers_db_dsn", SecretStr("test"))
    requested = []
    key = None if cached_result == "no_key" else SecretStr("test-key")
    monkeypatch.setattr(open_access.settings, "openalex_api_key", key)
    if cached_result == "slow_links":
        monkeypatch.setattr(open_access, "_OPENALEX_PDF_LINKS_SECONDS", 0.05)

    async def respond(request):
        host = request.url.host
        requested.append(host)
        if request.url.path == "/slow.pdf":
            assert host == "publisher.test"
            if cached_result == "slow_publisher":
                raise httpx.ReadTimeout("Publisher response timed out", request=request)
            await asyncio.Event().wait()
        if host == "content.openalex.org":
            assert request.headers["Authorization"] == "Bearer test-key"
            if cached_result == "quota":
                return httpx.Response(429)
            return httpx.Response(302, headers={"Location": "https://files.test/paper.pdf"})
        assert "Authorization" not in request.headers
        if request.url.path.startswith("/works/"):
            cached_host = "untrusted.test" if cached_result == "untrusted_url" else "content.openalex.org"
            record_doi = "10.1234/other" if cached_result == "wrong_doi" else "10.1234/example"
            locations = []
            if cached_result == "slow_links":
                locations = [
                    {"is_oa": True, "pdf_url": "https://publisher.test/slow.pdf"},
                    {"is_oa": True, "pdf_url": "https://publisher.test/second.pdf"},
                ]
            return httpx.Response(200, json={
                "id": "https://openalex.org/W123",
                "doi": f"https://doi.org/{record_doi}",
                "content_urls": {"pdf": f"https://{cached_host}/works/W123.pdf"},
                "best_oa_location": {"landing_page_url": "https://publisher.test/article"},
                "locations": locations,
            })
        if host == "files.test":
            return httpx.Response(200, content=b"%PDF- cached")
        assert host == "publisher.test"
        return httpx.Response(200, content=b"%PDF- publisher")

    async def read(pdf, **kwargs):
        title = "Different paper" if cached_result == "wrong_title" and pdf == b"%PDF- cached" else "Example title"
        return PdfText("full paper " * 300, [title])

    mock_downloads(monkeypatch, respond)
    monkeypatch.setattr(open_access, "read_pdf", read)
    source = "https://publisher.test/slow.pdf" if cached_result == "slow_publisher" else None
    result = asyncio.run(open_access.fetch_full_text("10.1234/example", source, title="Example title"))
    assert result and result.pages == ["Example title"]
    save.assert_awaited_once()
    assert save.await_args.args[2] == load.await_args.args[1]
    expected = {
        "available": ["content.openalex.org", "files.test"],
        "quota": ["content.openalex.org", "publisher.test"],
        "wrong_title": ["content.openalex.org", "files.test", "publisher.test"],
        "slow_publisher": ["content.openalex.org", "files.test"],
        "slow_links": ["publisher.test", "content.openalex.org", "files.test"],
    }
    if source:
        assert requested[0] == "publisher.test"
    assert requested[(2 if source else 1):] == expected.get(cached_result, ["publisher.test"])


def test_openalex_publisher_page_wins_over_arxiv_source(monkeypatch):
    requested = []

    def respond(request):
        requested.append(request.url.host)
        if request.url.path.startswith("/works/"):
            return httpx.Response(200, json={
                "best_oa_location": {"pdf_url": "https://arxiv.org/pdf/2401.04088"},
                "locations": [{"is_oa": True, "landing_page_url": "https://publisher.test/article"}],
            })
        assert request.url.host == "publisher.test"
        if request.url.path == "/article":
            return httpx.Response(200, text='<a href="/paper.pdf">PDF</a>', headers={"content-type": "text/html"})
        return httpx.Response(200, content=b"%PDF- publisher")

    async def read(pdf, **kwargs):
        assert pdf == b"%PDF- publisher"
        return PdfText("full paper " * 300, ["Example title"])

    mock_downloads(monkeypatch, respond)
    monkeypatch.setattr(open_access, "read_pdf", read)
    result = asyncio.run(open_access.fetch_full_text(
        "10.1234/example", "https://arxiv.org/abs/2401.04088", title="Example title",
    ))
    assert result and result.pages == ["Example title"]
    assert requested[1:] == ["publisher.test", "publisher.test"]


def test_arxiv_shares_same_pdf_and_skips_different_paper_during_cooldown(monkeypatch):
    requested = []
    clock = [100.]
    monkeypatch.setattr(open_access.settings, "m4_arxiv_fallback", True)
    monkeypatch.setattr(open_access, "_arxiv_next_start", 0.0)
    monkeypatch.setattr(open_access, "_arxiv_download", None)
    monkeypatch.setattr(open_access, "perf_counter", lambda: clock[0])

    async def respond(request):
        requested.append(request.url.path)
        if request.url.host == "publisher.test":
            return httpx.Response(302, headers={"location": "https://arxiv.org/abs/2401.04088"})
        await asyncio.sleep(0)
        return httpx.Response(200, content=b"%PDF- arxiv")

    async def read(pdf, **kwargs):
        return PdfText("full paper " * 300, ["Example title"])

    mock_downloads(monkeypatch, respond)
    monkeypatch.setattr(open_access, "read_pdf", read)

    async def check():
        direct = "https://arxiv.org/abs/2401.04088"
        other = "https://arxiv.org/abs/2310.10755"
        results = await asyncio.gather(
            open_access.fetch_full_text(None, "https://publisher.test/preprint"),
            open_access.fetch_full_text(None, direct),
        )
        assert all(result and result.pages == ["Example title"] for result in results)
        assert await open_access.fetch_full_text(None, direct)
        assert await open_access.fetch_full_text(None, other) is None
        clock[0] += 15
        assert await open_access.fetch_full_text(None, other)

    asyncio.run(check())
    assert requested.count("/pdf/2401.04088") == 1
    assert requested.count("/pdf/2310.10755") == 1
    assert "/abs/2401.04088" not in requested


def test_arxiv_respects_retry_after_across_papers(monkeypatch):
    requested = []
    clock = [100.]
    monkeypatch.setattr(open_access.settings, "m4_arxiv_fallback", True)
    monkeypatch.setattr(open_access, "_arxiv_next_start", 0.0)
    monkeypatch.setattr(open_access, "_arxiv_download", None)
    monkeypatch.setattr(open_access, "perf_counter", lambda: clock[0])

    def respond(request):
        requested.append(request.url.path)
        return httpx.Response(429, headers={"Retry-After": "45"})

    mock_downloads(monkeypatch, respond)

    async def check():
        assert await open_access.fetch_full_text(None, "https://arxiv.org/abs/2401.04088") is None
        clock[0] += 16
        assert await open_access.fetch_full_text(None, "https://arxiv.org/abs/2310.10755") is None
        assert len(requested) == 1
        clock[0] += 29
        assert await open_access.fetch_full_text(None, "https://arxiv.org/abs/2310.10755") is None
        assert len(requested) == 2

    asyncio.run(check())


def test_disabled_arxiv_is_skipped_even_when_a_publisher_redirects_there(monkeypatch):
    requested = []

    def respond(request):
        requested.append(request.url.host)
        assert request.url.host == "publisher.test"
        return httpx.Response(302, headers={"location": "https://arxiv.org/pdf/2401.04088"})

    monkeypatch.setattr(open_access.settings, "m4_arxiv_fallback", False)
    mock_downloads(monkeypatch, respond)
    result = asyncio.run(open_access.fetch_full_text(None, "https://publisher.test/article"))
    assert result is None
    assert requested == ["publisher.test"]


def test_html_fallback_checks_redirects_and_matches_the_paper_title(monkeypatch):
    requested = []

    def respond(request):
        requested.append(str(request.url))
        if request.url.path == "/article":
            return httpx.Response(302, headers={"location": "https://journal.test/papers/landing"})
        if request.url.path == "/papers/landing":
            return httpx.Response(200, headers={"content-type": "text/html"}, text="""
                <meta name="citation_pdf_url" content="blocked.pdf">
                <a href="wrong.pdf">PDF</a>
                <a href="correct.pdf">Download <b>PDF</b></a>
            """)
        if request.url.path == "/papers/blocked.pdf":
            return httpx.Response(302, headers={"location": "http://private.test/file.pdf"})
        return httpx.Response(200, content=b"%PDF- " + request.url.path.encode())

    async def read(pdf, **kwargs):
        assert kwargs["read_pdf_tables"]
        title = "Example title" if pdf.endswith(b"correct.pdf") else "Other paper"
        return PdfText("full paper " * 300, [title])

    mock_downloads(monkeypatch, respond)
    monkeypatch.setattr(open_access, "read_pdf", read)
    result = asyncio.run(open_access.fetch_full_text(
        None, "https://publisher.test/article", title="Example title", read_pdf_tables=True,
    ))
    assert result and result.pages == ["Example title"]
    assert requested == [
        "https://publisher.test/article",
        "https://journal.test/papers/landing",
        "https://journal.test/papers/blocked.pdf",
        "https://journal.test/papers/wrong.pdf",
        "https://journal.test/papers/correct.pdf",
    ]


@pytest.mark.parametrize(("status", "content_type", "body"), [
    (403, "text/html", b"<html>Access denied</html>"),
    (429, "text/html", b"<html>Try again later</html>"),
    (200, "text/html", b'<a href="appendix.pdf">Supplementary material</a>'),
    (200, "application/pdf", b"<html>This is not a PDF</html>"),
    (200, "application/pdf", b"%PDF- corrupt data"),
], ids=["blocked", "rate-limited", "supplement-only", "mislabeled", "corrupt"])
def test_unavailable_full_text_keeps_abstract_scope(monkeypatch, status, content_type, body):
    def respond(request):
        assert request.url.host == "publisher.test"
        return httpx.Response(status, headers={"content-type": content_type}, content=body)

    async def unreadable(pdf, **kwargs):
        assert pdf == b"%PDF- corrupt data"
        raise RuntimeError("Malformed PDF")

    mock_downloads(monkeypatch, respond)
    monkeypatch.setattr(open_access, "read_pdf", unreadable)
    request = AnalyzeRequest(
        title="Example title", abstract_text="The only available source.",
        source_url="https://publisher.test/article", allow_full_text=True,
    )
    resolved = asyncio.run(workflow._resolve_source({"request": request}))
    assert workflow._source_route(resolved) == "extract_abstract"
    assert resolved["abstract"] == "The only available source."


@pytest.mark.parametrize("has_static_metadata", [False, True], ids=["javascript-only", "static-metadata"])
def test_javascript_landing_page_uses_only_static_pdf_links(monkeypatch, has_static_metadata):
    requested = []

    def respond(request):
        requested.append(request.url.path)
        if request.url.path == "/paper.pdf":
            return httpx.Response(200, content=b"%PDF- valid")
        static_link = '<meta name="citation_pdf_url" content="/paper.pdf">' if has_static_metadata else ""
        html = static_link + """
            <div id="download"></div>
            <script>
                document.getElementById("download").innerHTML = '<a href="/paper.pdf">PDF</a>';
            </script>
        """
        return httpx.Response(200, headers={"content-type": "text/html"}, text=html)

    async def read(pdf, **kwargs):
        return PdfText("Example title " + "research methods " * 200, ["Example title"])

    mock_downloads(monkeypatch, respond)
    monkeypatch.setattr(open_access, "read_pdf", read)
    result = asyncio.run(open_access.fetch_full_text(None, "https://publisher.test/article", title="Example title"))
    assert bool(result) is has_static_metadata
    assert requested == (["/article", "/paper.pdf"] if has_static_metadata else ["/article"])


@pytest.fixture
def scanned_pdf():
    with pymupdf.open() as source, pymupdf.open() as scan:
        page = source.new_page()
        page.insert_text((50, 50), "Example title: experiment results")
        page.insert_text((50, 80), "Table 1. Test accuracy was 84.0 percent.")
        scan.new_page().insert_image(page.rect, pixmap=page.get_pixmap())
        assert not scan[0].get_text().strip()
        return scan.tobytes()


@pytest.mark.parametrize("table_mode", [False, True], ids=["plain", "table-mode"])
def test_remote_scan_without_text_falls_back_to_abstract(monkeypatch, scanned_pdf, table_mode):
    mock_downloads(monkeypatch, lambda request: httpx.Response(200, content=scanned_pdf))
    request = AnalyzeRequest(
        title="Example title", abstract_text="Independent abstract.",
        source_url="https://publisher.test/scan.pdf", allow_full_text=True, read_pdf_tables=table_mode,
    )
    resolved = asyncio.run(workflow._resolve_source({"request": request}))
    assert workflow._source_route(resolved) == "extract_abstract"
    assert resolved["pdf_pages"] == []


def test_uploaded_scan_reports_missing_text(scanned_pdf):
    request = AnalyzeRequest(
        title="Example title", pdf_base64=base64.b64encode(scanned_pdf).decode(), read_pdf_tables=True,
    )
    with pytest.raises(HTTPException) as error:
        asyncio.run(workflow._resolve_source({"request": request}))
    assert error.value.status_code == 422
    assert "không có văn bản" in error.value.detail
