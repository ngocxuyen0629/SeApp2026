import asyncio

import httpx
import pytest

from app.analysis import extraction, workflow
from app.analysis.schemas import AnalyzeRequest
from processed_pdf import PdfText, ar5iv


@pytest.mark.parametrize("case", ["matched", "no_quote", "unavailable"])
def test_m4_downloads_pdf_only_when_usable_html_is_unavailable(monkeypatch, case):
    identifier = "2105.15203"
    title = "Example paper"
    section_url = f"https://ar5iv.labs.arxiv.org/html/{identifier}#S1"
    pdf_url = f"https://arxiv.org/pdf/{identifier}"
    quote = "We used AdamW for Cityscapes."
    html = f"""<title>[{identifier}] {title}</title>
        <section id="S1" class="ltx_section">
        <h2>1 Methods</h2><p>We used <em>AdamW</em> for Cityscapes.</p>
        <section id="S1.SS1" class="ltx_subsection"><h3>1.1 Details</h3><p>Separate excerpt.</p></section>
        </section>"""
    calls = []
    client = httpx.AsyncClient

    def respond(request):
        assert str(request.url) == section_url.split("#")[0]
        calls.append("html")
        if case == "unavailable":
            return httpx.Response(307, headers={"Location": f"https://arxiv.org/abs/{identifier}"})
        return httpx.Response(200, headers={"Content-Type": "text/html"}, text=html)

    async def no_cache(*args):
        return None

    async def pdf(*args, **kwargs):
        calls.append("pdf")
        return PdfText(quote, [quote], archive_sha256="a" * 64)

    async def extract(header, text, *, source_label, http_client=None, repair_feedback=None):
        evidence = "A sentence absent from the source." if case == "no_quote" and source_label == "Full text" else quote
        return {"fields": {"methodology": {"value": "AdamW", "evidence": [{"text": evidence}]}}}

    monkeypatch.setattr(ar5iv.httpx, "AsyncClient",
                        lambda **kwargs: client(transport=httpx.MockTransport(respond), **kwargs))
    monkeypatch.setattr(ar5iv.settings, "scholar_gateway_url", "")
    monkeypatch.setattr(ar5iv, "_local_fetcher", ar5iv.Ar5ivFetcher())
    monkeypatch.setattr(workflow, "lookup_document", no_cache)
    monkeypatch.setattr(workflow, "fetch_full_text", pdf)
    monkeypatch.setattr(extraction, "extract_source", extract)
    result = asyncio.run(workflow.analyze_paper(AnalyzeRequest(
        title=title, doi=f"10.48550/arXiv.{identifier}", allow_full_text=True, abstract_text=quote,
    )))

    evidence = result.fields["methodology"].evidence[0]
    if case == "matched":
        assert result.scope == "FULL_TEXT"
        assert calls == ["html"]
        assert (evidence.location, evidence.section_url, evidence.source_url) == ("HTML · 1 Methods", section_url, pdf_url)
        assert result.pdf_sha256 is None
    elif case == "no_quote":
        assert result.scope == "ABSTRACT"
        assert calls == ["html"]
        assert evidence.location == "Abstract" and evidence.section_url is None
    else:
        assert result.scope == "FULL_TEXT"
        assert calls == ["html", "pdf"]
        assert evidence.location == "PDF p. 1" and evidence.section_url is None
        assert result.pdf_sha256 == "a" * 64


@pytest.mark.parametrize(("doi", "url"), [
    ("10.18653/v1/N19-1423", "https://arxiv.org/abs/1810.04805"),
    ("10.48550/arXiv.1810.04805", "https://arxiv.org/abs/1810.04805v2"),
    (None, "https://arxiv.org/abs/1810.04805v2"),
])
def test_ar5iv_does_not_replace_an_exact_publication_or_revision(doi, url, monkeypatch):
    def unexpected(**kwargs):
        pytest.fail("incompatible version must not request ar5iv")

    monkeypatch.setattr(ar5iv.httpx, "AsyncClient", unexpected)
    assert asyncio.run(ar5iv.fetch_ar5iv(doi, url, "BERT")) is None


@pytest.mark.parametrize("status", [429, 503, None, 404])
def test_ar5iv_retries_only_transient_failures(monkeypatch, status):
    monkeypatch.setattr(ar5iv, "_START_INTERVAL_SECONDS", 0.02)
    starts = []

    async def check():
        loop = asyncio.get_running_loop()
        now = loop.time()

        async def advance_clock(seconds):
            nonlocal now
            now += seconds

        monkeypatch.setattr(loop, "time", lambda: now)
        monkeypatch.setattr(ar5iv.asyncio, "sleep", advance_clock)

        async def respond(request):
            starts.append(now)
            if len(starts) == 1:
                if status is None:
                    raise httpx.ReadTimeout("read stalled", request=request)
                return httpx.Response(status, headers={"Retry-After": "0"})
            return httpx.Response(200, headers={"Content-Type": "text/html"}, content=b"<html>")

        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await ar5iv.Ar5ivFetcher().fetch(client, "2105.15203")

    result = asyncio.run(check())
    if status == 404:
        assert result is None and len(starts) == 1
    else:
        assert result == b"<html>" and len(starts) == 2
        assert starts[1] - starts[0] >= (0.99 if status is None else 0.019)


def test_ar5iv_honors_retry_after_across_papers_without_waiting_past_budget():
    requests = []

    def respond(request):
        requests.append(request.url.path)
        return httpx.Response(503, headers={"Retry-After": "60"})

    async def check():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            fetcher = ar5iv.Ar5ivFetcher()
            assert await fetcher.fetch(client, "2105.15203") is None
            assert await fetcher.fetch(client, "1706.03762") is None

    asyncio.run(check())
    assert requests == ["/html/2105.15203"]
