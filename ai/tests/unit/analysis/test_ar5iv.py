import asyncio

import httpx
import pytest

from app.analysis import extraction, workflow
from app.analysis.schemas import AnalyzeRequest
from processed_pdf import PdfText, ar5iv


@pytest.mark.parametrize("matched", [True, False])
def test_m4_grounds_html_quotes_and_only_downloads_pdf_on_fallback(monkeypatch, matched):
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
        return httpx.Response(200, headers={"Content-Type": "text/html"}, text=html)

    async def no_cache(*args):
        return None

    async def pdf(*args, **kwargs):
        calls.append("pdf")
        return PdfText(quote, [quote], archive_sha256="a" * 64)

    async def extract(header, text, *, source_label):
        evidence = quote if matched or calls[-1] == "pdf" else "A sentence absent from the source."
        return {"fields": {"methodology": {"value": "AdamW", "evidence": [{"text": evidence}]}}}

    monkeypatch.setattr(ar5iv.httpx, "AsyncClient",
                        lambda **kwargs: client(transport=httpx.MockTransport(respond), **kwargs))
    monkeypatch.setattr(workflow, "lookup_document", no_cache)
    monkeypatch.setattr(workflow, "fetch_full_text", pdf)
    monkeypatch.setattr(extraction, "extract_source", extract)
    result = asyncio.run(workflow.analyze_paper(AnalyzeRequest(
        title=title, doi=f"10.48550/arXiv.{identifier}", allow_full_text=True,
    )))

    assert result.scope == "FULL_TEXT"
    evidence = result.fields["methodology"].evidence[0]
    if matched:
        assert calls == ["html"]
        assert (evidence.location, evidence.section_url, evidence.source_url) == ("HTML · 1 Methods", section_url, pdf_url)
        assert result.pdf_sha256 is None
    else:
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
