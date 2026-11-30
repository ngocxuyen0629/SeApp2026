import asyncio

import httpx
import pymupdf
import pytest

from app.analysis import extraction, workflow
from app.analysis.schemas import AnalyzeRequest
from app.core import fulltext_cache
from app.core.config import settings
from app.papers import benchmark_search as m3, benchmark_text
from app.papers.benchmark_models import BenchmarkPlan


@pytest.fixture(autouse=True)
def cache_path(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "fulltext_cache_path", tmp_path / "fulltext.sqlite")
    monkeypatch.setattr(settings, "fulltext_cache_ttl_seconds", 60)


def _cityscapes_pdf():
    with pymupdf.open() as document:
        page = document.new_page()
        page.insert_text((40, 55), "Experiments on the Cityscapes semantic segmentation benchmark.")
        page.insert_text((40, 90), "Table 1. Cityscapes results")
        for y, row in [
            (110, ["Method", "mIoU (val)", "mIoU (test)"]),
            (128, ["AFA-DLA (Ours)", "85.14", "83.58"]),
        ]:
            for x, cell in zip((40, 175, 265), row):
                page.insert_text((x, y), cell)
        return document.tobytes()


def test_m3_pdf_is_downloaded_once_and_m4_reuses_the_split_columns(monkeypatch):
    url = "https://publisher.example/afa.pdf"
    final_url = "https://archive.example/final.pdf"
    doi = "10.1109/WACV56688.2023.00018"
    paper = m3.row_from({
        "paperId": "a" * 40, "title": "Dense Prediction With Attentive Feature Aggregation",
        "externalIds": {"DOI": doi}, "openAccessPdf": {"url": url},
    })
    plan = BenchmarkPlan(name="Cityscapes", seed_title="Dataset paper", task="semantic segmentation",
                         terms=["semantic segmentation"], metrics=["mIoU"])
    requests = []

    def respond(request):
        requests.append(str(request.url))
        if request.url.host == 'api.openalex.org':
            return httpx.Response(404)
        if str(request.url) == url:
            return httpx.Response(302, headers={"Location": final_url})
        assert str(request.url) == final_url
        return httpx.Response(200, content=_cityscapes_pdf())

    async def blocked(*args):
        pytest.fail("M4 tried to download a document already cached by M3")

    async def extract(system, prompt):
        assert "Method | mIoU (val) | mIoU (test)" in prompt
        assert "AFA-DLA (Ours) | 85.14 | 83.58" in prompt
        return {"fields": {"main_findings": {
            "value": "85.14 mIoU on validation and 83.58 mIoU on test.",
            "evidence": [{"text": "AFA-DLA (Ours) | 85.14 | 83.58"}],
        }}, "confidence": 0.9}

    monkeypatch.setattr(benchmark_text, "_is_public_http_url", lambda _: True)
    monkeypatch.setattr(workflow, "fetch_full_text", blocked)
    monkeypatch.setattr(extraction, "_call_tool", extract)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            await m3._collect_pdf_evidence([paper], plan, client, 3)
        request = AnalyzeRequest(title=paper["title"], doi=f"https://doi.org/{doi}",
                                 source_url=url, allow_full_text=True)
        response = await workflow.analyze_paper(request)
        assert response.scope == "FULL_TEXT"
        assert response.fields["main_findings"].value == "85.14 mIoU on validation and 83.58 mIoU on test."
        assert [q.text for q in response.fields["main_findings"].evidence] == ["AFA-DLA (Ours) | 85.14 | 83.58"]

    asyncio.run(run())
    assert requests[0].startswith('https://api.openalex.org/works/https://doi.org/')
    assert requests[1:] == [url, final_url]


def test_cache_respects_expiry_and_arxiv_revision(monkeypatch):
    monkeypatch.setattr(fulltext_cache, "time", lambda: 1000)

    async def run():
        await fulltext_cache.store_document(
            "https://arxiv.org/html/2501.12345v2", "Public version two.", [],
            source_kind="arxiv_html", scholar_id="a" * 40,
        )
        assert await fulltext_cache.lookup_document(None, "https://arxiv.org/abs/2501.12345v1") is None
        assert await fulltext_cache.lookup_document("10.48550/arXiv.2501.12345v1", None) is None
        assert await fulltext_cache.lookup_document(
            "10.48550/arXiv.2501.12345v1", "https://arxiv.org/abs/2501.12345",
        ) is None
        hit = await fulltext_cache.lookup_document(None, "https://arxiv.org/pdf/2501.12345")
        assert hit.text == "Public version two."
        assert hit.source_kind == "arxiv_html"
        assert hit.source_url.endswith("v2")
        assert await fulltext_cache.lookup_document(None, "https://example.org/" + "a" * 40) is None
        assert await fulltext_cache.lookup_document(None, "https://www.semanticscholar.org/paper/Test/" + "a" * 40)
        monkeypatch.setattr(fulltext_cache, "time", lambda: 1061)
        assert await fulltext_cache.lookup_document(None, "https://arxiv.org/abs/2501.12345v2") is None

    asyncio.run(run())


def test_m4_prefers_supplied_text_and_downloads_on_cache_miss(monkeypatch):
    async def download(doi, url):
        assert doi == "10.9999/cache-miss"
        return "Downloaded text."

    monkeypatch.setattr(workflow, "fetch_full_text", download)

    async def run():
        await fulltext_cache.store_document(
            "https://publisher.example/one.pdf", "Cached text.", [],
            doi="10.9999/cached", source_kind="semantic_scholar_pdf",
        )
        hit = await fulltext_cache.lookup_document(None, "https://doi.org/10.9999/CACHED?ref=example")
        assert hit.text == "Cached text."
        supplied = AnalyzeRequest(title="P", doi="10.9999/cached", allow_full_text=True, full_text="Supplied text.")
        disabled = AnalyzeRequest(title="P", doi="10.9999/cached", allow_full_text=False)
        missing = AnalyzeRequest(title="P", doi="10.9999/cache-miss", allow_full_text=True)
        assert (await workflow._resolve_source({"request": supplied}))["full_text"] == "Supplied text."
        assert (await workflow._resolve_source({"request": disabled}))["full_text"] == ""
        assert (await workflow._resolve_source({"request": missing}))["full_text"] == "Downloaded text."

    asyncio.run(run())


def test_unreadable_cache_keeps_m4_download_fallback(monkeypatch):
    settings.fulltext_cache_path.write_text("not sqlite", encoding="utf-8")

    async def download(doi, url):
        return "Downloaded text."

    monkeypatch.setattr(workflow, "fetch_full_text", download)
    req = AnalyzeRequest(title="P", doi="10.9999/cache-unreadable", allow_full_text=True)
    assert asyncio.run(workflow._resolve_source({"request": req}))["full_text"] == "Downloaded text."


def test_changed_source_does_not_keep_old_aliases():
    url = "https://publisher.example/one.pdf"
    scholar = "https://www.semanticscholar.org/paper/Paper/" + "a" * 40

    async def run():
        await fulltext_cache.store_document(
            url, "Old content.", [], doi="10.9999/old", scholar_id="a" * 40, source_kind="semantic_scholar_pdf",
        )
        await fulltext_cache.store_document(
            url, "New content.", [], doi="10.9999/new", source_kind="semantic_scholar_pdf",
        )
        assert await fulltext_cache.lookup_document(None, scholar) is None
        assert (await fulltext_cache.lookup_document("10.9999/new", url)).text == "New content."

    asyncio.run(run())


def test_explicit_pdf_url_does_not_reuse_a_different_source_with_same_doi():
    async def run():
        await fulltext_cache.store_document(
            "https://publisher.example/one.pdf", "One version.", [],
            doi="10.9999/article", source_kind="semantic_scholar_pdf",
        )
        assert await fulltext_cache.lookup_document("10.9999/article", "https://publisher.example/two.pdf") is None

    asyncio.run(run())


def test_render_cache_preserves_split_labels_above_repeated_column_headers():
    cached = fulltext_cache.CachedDocument("https://publisher.example/one.pdf", "semantic_scholar_pdf", 1, "Paper text.", [
        {"caption": "Table 1. Cityscapes", "page": 5, "scope": "Validation Test",
         "rows": [["Method", "mIoU", "mIoU"], ["AFA-DLA", "85.14", "83.58"]]},
    ])
    assert "Validation Test\nMethod | mIoU | mIoU\nAFA-DLA | 85.14 | 83.58" in cached.analysis_text()


def test_refreshing_the_same_document_keeps_tables_found_by_both_searches():
    url = "https://publisher.example/two-benchmarks.pdf"
    city = {"caption": "Cityscapes", "rows": [["Method", "mIoU (test)"], ["AFA-DLA", "83.58"]]}
    bdd = {"caption": "BDD100K", "rows": [["Method", "mIoU (test)"], ["AFA-DLA", "58.47"]]}

    async def run():
        for table in (city, bdd, city):
            await fulltext_cache.store_document(url, "Abbreviated paper for two benchmarks.", [table],
                                                doi="10.9999/article", source_kind="semantic_scholar_pdf")
        hit = await fulltext_cache.lookup_document("10.9999/article", url)
        assert hit.tables == [city, bdd]

    asyncio.run(run())


def test_render_cache_omits_pdf_grid_with_conflicting_captions():
    rows = [["Method", "mIoU"], ["AFA-DLA", "83.58"]]
    cached = fulltext_cache.CachedDocument("https://publisher.example/one.pdf", "semantic_scholar_pdf", 1,
                                          "Original PDF text.", [
                                              {"caption": "Table 1. Cityscapes", "rows": rows},
                                              {"caption": "Table 4. BDD100K", "rows": rows},
                                          ])
    assert cached.analysis_text() == "Original PDF text."
