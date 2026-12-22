"""Open-access PDF lookup, download, and text extraction shared by paper workflows."""
import asyncio
import ipaddress
import logging
import re
import socket
from collections.abc import Callable
from email.utils import parsedate_to_datetime
from hashlib import sha256
from html.parser import HTMLParser
from time import perf_counter, time
from urllib.parse import quote, urljoin

import httpx

from app.core.config import settings
from app.core.paper_identity import arxiv_id, is_arxiv, normalize_doi, title_key
from app.core.processed_paper_store import load_source, paper_key, save_source, source_key

from . import PdfText, read_pdf
from .archive import archive_pdf, archived_pdf_path

MAX_PDF_BYTES = 25 * 1024 * 1024
MAX_HTML_BYTES = 512 * 1024
_PDF_ATTEMPT_SECONDS = 8
_OPENALEX_PDF_LINKS_SECONDS = 12
_ARXIV_INTERVAL_SECONDS = 15
_arxiv_next_start = 0.0
_arxiv_download: tuple[str, asyncio.Task] | None = None
log = logging.getLogger(__name__)


class PdfFetchTimeout(TimeoutError):
    """A download timed out and no fallback provided a readable PDF."""


def public_web_url(url):
    try:
        parsed = httpx.URL(url)
    except (httpx.InvalidURL, TypeError, ValueError):
        return None
    if (parsed.scheme not in ('http', 'https') or not parsed.host or parsed.userinfo
            or parsed.port not in (None, 443 if parsed.scheme == 'https' else 80)
            or len(str(parsed)) > 1000):
        return None
    return parsed.copy_with(fragment=None)


def is_public_http_url(url: str) -> bool:
    """Blocks non-http(s) and private/loopback targets so the service cannot be used for SSRF."""
    parsed = public_web_url(url)
    if parsed is None:
        return False
    try:
        infos = socket.getaddrinfo(parsed.host, parsed.port or (443 if parsed.scheme == "https" else 80))
    except socket.gaierror:
        return False
    return bool(infos) and all(ipaddress.ip_address(i[4][0]).is_global for i in infos)


async def _openalex_locations(client, doi):
    bare = normalize_doi(doi).removeprefix("https://dx.doi.org/").removeprefix("http://dx.doi.org/")
    if not bare:
        return [], [], None
    try:
        async with asyncio.timeout(_PDF_ATTEMPT_SECONDS):
            response = await client.get(f"{settings.openalex_base_url}/works/doi:{quote(bare, safe='/')}")
        response.raise_for_status()
        work = response.json()
    except (TimeoutError, httpx.HTTPError, ValueError):
        return [], [], None
    locations = [work.get("best_oa_location") or {}]
    locations.extend(loc for loc in work.get("locations") or [] if loc.get("is_oa"))
    cached_pdf = (work.get("content_urls") or {}).get("pdf")
    work_id = (work.get("id") or "").rsplit("/", 1)[-1]
    if (normalize_doi(work.get("doi")) != bare or not re.fullmatch(r"W[0-9]+", work_id)
            or cached_pdf != f"https://content.openalex.org/works/{work_id}.pdf"):
        cached_pdf = None
    return ([loc.get("pdf_url") for loc in locations if loc.get("pdf_url")],
            [loc.get("landing_page_url") for loc in locations if loc.get("landing_page_url")]
            + [(work.get("open_access") or {}).get("oa_url")], cached_pdf)


class _ArticlePdfLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.metadata = []
        self.anchors = []
        self.href = None
        self.label = []

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == "meta" and (attributes.get("name") or "").casefold() == "citation_pdf_url":
            if url := attributes.get("content"):
                self.metadata.append(url)
        if tag == "a":
            self.href = attributes.get("href")
            self.label = []

    def handle_data(self, data):
        if self.href:
            self.label.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self.href:
            label = " ".join("".join(self.label).casefold().split())
            if label in {"pdf", "paper", "full text", "download pdf", "download paper"}:
                self.anchors.append(self.href)
            self.href = None


async def _download(client, url, *, allow_html=False, deferred_arxiv=None, max_requests=5, headers=None,
                    pdf_started=None):
    # Follow a bounded chain and apply the same public-address policy to each hop.
    try:
        for _ in range(max_requests):
            if deferred_arxiv is not None and is_arxiv(url):
                if identifier := arxiv_id(url):
                    deferred_arxiv.setdefault(identifier)
                return None
            if not await asyncio.to_thread(is_public_http_url, url):
                return None
            async with client.stream("GET", url, headers=headers, follow_redirects=False) as response:
                if response.next_request is not None:
                    url = str(response.next_request.url)
                    headers = None  # The OpenAlex key belongs only on the first request.
                    continue
                if is_arxiv(url) and response.status_code in {429, 503}:
                    _respect_arxiv_retry_after(response.headers.get("Retry-After"))
                if response.status_code != 200:
                    return None
                html = allow_html and "html" in response.headers.get("content-type", "").lower()
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    had_signature = len(body) >= 5
                    body += chunk
                    if len(body) >= 5:
                        pdf = body.startswith(b"%PDF-")
                        if (not pdf and not html) or len(body) > (MAX_PDF_BYTES if pdf else MAX_HTML_BYTES):
                            return None
                        if pdf and not had_signature and pdf_started:
                            pdf_started()
                return str(response.url), bytes(body)
    except httpx.TimeoutException:
        raise
    except (httpx.HTTPError, httpx.InvalidURL, ValueError):
        return None
    return None


def _respect_arxiv_retry_after(value):
    global _arxiv_next_start
    if not value:
        return
    try:
        if value.isascii() and value.isdecimal():
            until = perf_counter() + int(value)
        else:
            until = perf_counter() + parsedate_to_datetime(value).timestamp() - time()
    except (ValueError, TypeError, OverflowError):
        return
    _arxiv_next_start = max(_arxiv_next_start, until)


async def fetch_arxiv_pdf(identifier, *, wait=False):
    global _arxiv_next_start, _arxiv_download

    async def download():
        global _arxiv_next_start
        try:
            async with asyncio.timeout(8), httpx.AsyncClient(timeout=8, headers={"User-Agent": "Scholia/0.1"}) as client:
                return await _download(client, f"https://arxiv.org/pdf/{identifier}", max_requests=1)
        except (TimeoutError, httpx.TimeoutException):
            return None
        finally:
            _arxiv_next_start = max(_arxiv_next_start, perf_counter() + _ARXIV_INTERVAL_SECONDS)

    while True:
        now = perf_counter()
        if _arxiv_download is not None:
            previous, pending = _arxiv_download
            if previous == identifier and (not pending.done() or now < _arxiv_next_start):
                return await asyncio.shield(pending)
            if not pending.done():
                if not wait:
                    return None
                await asyncio.shield(pending)
                continue
        if now >= _arxiv_next_start:
            break
        if not wait:
            return None
        await asyncio.sleep(_arxiv_next_start - now)
    _arxiv_next_start = perf_counter() + _ARXIV_INTERVAL_SECONDS
    task = asyncio.create_task(download())
    _arxiv_download = (identifier, task)
    return await asyncio.shield(task)


async def _fetch_arxiv(identifier):
    if not (gateway := settings.scholar_gateway_url.rstrip("/")):
        return await fetch_arxiv_pdf(identifier)
    key = settings.clarification_service_key
    try:
        async with httpx.AsyncClient(timeout=31) as client:
            response = await client.get(
                f"{gateway}/arxiv/pdf", params={"identifier": identifier},
                headers={"X-Service-Key": key.get_secret_value() if key else ""},
            )
            if response.status_code == 200:
                return str(response.url), response.content
    except httpx.HTTPError:
        pass
    return None


async def fetch_full_text(doi: str | None, source_url: str | None, *, title: str = "",
                          read_pdf_tables: bool = False, retain_pdf: bool = False,
                          native_pages_only: bool = False, landing_pdf_timeout: float | None = None,
                          raise_on_timeout: bool = False, progress: Callable[[str], None] | None = None) -> PdfText | None:
    """Return a readable PDF, or optionally report a timeout after trying the fallbacks."""
    started = perf_counter()
    expected_title = title_key(title)
    models_path = None if read_pdf_tables or native_pages_only else settings.pdf_docling_models_path
    parser = "tables" if read_pdf_tables else "docling" if models_path is not None else "native"
    key = source_key(doi or "", source_url or "", expected_title, parser, str(models_path),
                     str(settings.m4_arxiv_fallback))
    if cached := await load_source("pdf", key):
        digest = cached["sha256"]
        if not retain_pdf or settings.fulltext_cache_path is None:
            return PdfText(cached["text"], cached["pages"])
        # Page citations must still open the exact PDF from which these pages were read.
        if re.fullmatch(r"[a-f0-9]{64}", digest) and (path := archived_pdf_path(digest)) and path.is_file():
            return PdfText(cached["text"], cached["pages"], archive_sha256=digest)
    seen = set()
    timed_out = False
    arxiv_candidates = dict.fromkeys(filter(None, (arxiv_id(source_url), arxiv_id(doi))))

    async def read_download(result, *, verify_title=False, arxiv_identifier=None):
        if not result or not result[1].startswith(b"%PDF-"):
            return None
        # Leave time to return the plain text before the outer fetch deadline.
        remaining = settings.fulltext_fetch_timeout_seconds - (perf_counter() - started) - 1
        try:
            document = await read_pdf(result[1], timeout=remaining, read_pdf_tables=read_pdf_tables,
                                      models_path=models_path)
        except (RuntimeError, ValueError):
            return None
        if verify_title and (not expected_title or expected_title not in title_key(" ".join(document.pages[:2]))):
            return None
        if len(document.text) <= 2000:
            return None
        if retain_pdf or settings.processed_papers_db_dsn:
            try:
                document.archive_sha256 = await asyncio.to_thread(archive_pdf, result[1])
            except OSError:
                log.warning("Could not archive PDF used for a citation", exc_info=True)
        if settings.processed_papers_db_dsn:
            resolved_url = (f"https://arxiv.org/pdf/{arxiv_identifier}" if arxiv_identifier
                            else result[0].split("?", 1)[0].split("#", 1)[0])
            digest = document.archive_sha256 or sha256(result[1]).hexdigest()
            await save_source(
                paper_key(doi, source_url or resolved_url), "pdf", key, resolved_url,
                {"text": document.text, "pages": document.pages, "sha256": digest, "parser": parser},
                reusable=document.tables_complete,
            )
        return document

    async def fetch_once(client, url, *, allow_html=False, headers=None, timeout=None, finish_stream=False):
        nonlocal timed_out
        request = (url, allow_html, bool(headers))
        if not url or request in seen:
            return None
        seen.add(request)
        if progress:
            progress("finding_pdf")
        try:
            async with asyncio.timeout(_PDF_ATTEMPT_SECONDS if timeout is None else timeout) as deadline:
                def pdf_started():
                    if progress:
                        progress("downloading_pdf")
                    if finish_stream:
                        # HTTP read inactivity and the caller's total PDF deadline still apply.
                        deadline.reschedule(None)

                return await _download(client, url, allow_html=allow_html, deferred_arxiv=arxiv_candidates,
                                       headers=headers, pdf_started=pdf_started)
        except (TimeoutError, httpx.TimeoutException):
            timed_out = True
            return None

    async with httpx.AsyncClient(timeout=8, headers={"User-Agent": "Scholia/0.1"}) as client:
        parsed = public_web_url(source_url)
        direct = str(parsed) if parsed and not is_arxiv(str(parsed)) and parsed.path.lower().endswith(".pdf") else None
        if document := await read_download(await fetch_once(client, direct)):
            return document

        pdf_urls, landing_urls, cached_pdf = await _openalex_locations(client, doi)
        for url in filter(None, (*pdf_urls, *landing_urls)):
            if is_arxiv(url) and (identifier := arxiv_id(url)):
                arxiv_candidates.setdefault(identifier)
        pdf_urls.extend(url for url in landing_urls
                        if (parsed := public_web_url(url)) and parsed.path.lower().endswith(".pdf"))
        publisher_deadline = perf_counter() + _OPENALEX_PDF_LINKS_SECONDS
        for url in list(dict.fromkeys(url for url in pdf_urls if not is_arxiv(url)))[:4]:
            remaining = publisher_deadline - perf_counter()
            if remaining <= 0:
                break
            if document := await read_download(await fetch_once(client, url, timeout=min(remaining, _PDF_ATTEMPT_SECONDS))):
                return document
        if cached_pdf and expected_title and (api_key := settings.openalex_api_key):
            result = await fetch_once(client, cached_pdf, headers={"Authorization": f"Bearer {api_key.get_secret_value()}"})
            if document := await read_download(result, verify_title=True):
                return document

        # shortcut: one HTML hop on curated landing pages only; expand if full-text coverage needs it.
        for url in list(dict.fromkeys(url for url in (*landing_urls, source_url) if url and not is_arxiv(url)))[:2]:
            result = await fetch_once(client, url, allow_html=True)
            if not result:
                continue
            final_url, body = result
            if body.startswith(b"%PDF-"):
                if document := await read_download(result, verify_title=True):
                    return document
                continue
            links = _ArticlePdfLinks()
            links.feed(body.decode("utf-8", errors="replace"))
            for href in list(dict.fromkeys(links.metadata + links.anchors))[:3]:
                try:
                    url = urljoin(final_url, href)
                except ValueError:
                    continue
                if document := await read_download(await fetch_once(
                    client, url, timeout=landing_pdf_timeout, finish_stream=landing_pdf_timeout is not None,
                ), verify_title=True):
                    return document
    if settings.m4_arxiv_fallback and arxiv_candidates:
        identifier = next(iter(arxiv_candidates))
        if document := await read_download(await _fetch_arxiv(identifier), verify_title=bool(expected_title),
                                           arxiv_identifier=identifier):
            return document
    if timed_out and raise_on_timeout:
        raise PdfFetchTimeout("PDF download timed out")
    return None
