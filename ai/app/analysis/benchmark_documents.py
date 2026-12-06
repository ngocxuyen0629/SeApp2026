"""Read public article HTML or PDF for comparisons."""

import asyncio
from html.parser import HTMLParser
from ipaddress import ip_address
from pathlib import Path
import re
import socket
from urllib.parse import urljoin

import httpx

from ..core.open_access import public_web_url
from ..core.paper_identity import normalize_doi, title_key
from . import benchmark_arxiv
from .benchmark_text import document_read_budget

_MAX_TEXT_BYTES = 2_000_000
_MAX_PDF_BYTES = 12_000_000
_MAX_BENCHMARK_PDF_BYTES = 30_000_000
_BLOCKED_PDF_HOSTS = tuple(
    Path(__file__).with_name('benchmark_pdf_blocked_hosts.txt').read_text(encoding='utf-8').split()
)
_BODY_SECTIONS = re.compile(
    r'^\s*(?:\d+(?:\.\d+)*\.?\s+)?'
    r'(?P<section>introduction|(?:materials and )?methods?|experiments?|results?|discussion|conclusions?)'
    r'(?:\s*[:–-]\s*[^\n]{0,35})?\s*$', re.I | re.M,
)

async def _pinned_request(url):
    """Use the validated address for TCP while authenticating the original TLS host."""
    loop = asyncio.get_running_loop()
    port = 443 if url.scheme == 'https' else 80
    results = await loop.getaddrinfo(url.raw_host.decode('ascii'), port, type=socket.SOCK_STREAM)
    addresses = [ip_address(row[4][0]) for row in results]
    if not addresses or any(not addr.is_global or addr.is_multicast for addr in addresses):
        return None
    address = next((addr for addr in addresses if addr.version == 4), addresses[0])
    return httpx.Request('GET', url.copy_with(host=str(address)),
                         headers={'Host': url.netloc.decode('ascii'), 'Accept-Encoding': 'identity',
                                  'User-Agent': 'Scholia research evidence reader'},
                         extensions={'sni_hostname': url.raw_host.decode('ascii')})


async def fetch(client, url, *, pdf_only=False, on_failure=None):
    pdf_limit = _MAX_BENCHMARK_PDF_BYTES if pdf_only else _MAX_PDF_BYTES
    followed_pdf_link = False
    try:
        async with document_read_budget(18 if pdf_only else 8):
            for _ in range(4):
                current = public_web_url(url)
                if not current:
                    return None
                host = current.host.rstrip('.')
                if pdf_only and any(host == blocked or host.endswith(f'.{blocked}') for blocked in _BLOCKED_PDF_HOSTS):
                    if on_failure:
                        on_failure('blocked')
                    return None
                if not (request := await _pinned_request(current)):
                    return None
                if pdf_only:
                    await benchmark_arxiv._pace(str(current))
                # Build each redirect from the public URL, never the pinned socket address.
                response = await client.send(request, stream=True, follow_redirects=False)
                try:
                    if response.is_redirect and (location := response.headers.get('location')):
                        url = urljoin(str(current), location)
                        continue
                    if not response.is_success or response.headers.get('content-encoding', 'identity').lower() != 'identity':
                        if on_failure and response.status_code in (401, 403):
                            on_failure('blocked')
                        return None
                    media_type = response.headers.get('content-type', '').split(';', 1)[0].lower()
                    body = bytearray()
                    landing_page = pdf_only and not followed_pdf_link and media_type == 'text/html'
                    async for chunk in response.aiter_raw(chunk_size=65536):
                        body.extend(chunk)
                        if pdf_only and len(body) >= 5 and not body.startswith(b'%PDF-'):
                            if not landing_page or len(body) >= 131_072:
                                break
                        limit = pdf_limit if body.startswith(b'%PDF-') else _MAX_TEXT_BYTES
                        if len(body) > limit:
                            if on_failure:
                                on_failure('too_large')
                            return None
                    if not pdf_only or body.startswith(b'%PDF-'):
                        return str(current), media_type, bytes(body)
                    if landing_page:
                        page = _PdfLink()
                        page.feed(bytes(body).decode('utf-8', errors='replace'))
                        if page.url:
                            url = urljoin(str(current), page.url)
                            followed_pdf_link = True
                            continue
                    if on_failure:
                        on_failure('not_pdf')
                    return None
                finally:
                    await response.aclose()
    except (TimeoutError, OSError, httpx.HTTPError, httpx.InvalidURL, ValueError) as error:
        if on_failure and isinstance(error, (TimeoutError, httpx.TimeoutException)):
            on_failure('timeout')
        return None
    return None


class _PdfLink(HTMLParser):
    url = None

    def handle_starttag(self, tag, attrs):
        if tag == 'meta':
            values = dict(attrs)
            if (values.get('name') or values.get('property') or '').lower() == 'citation_pdf_url':
                self.url = self.url or values.get('content')


class _JournalHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta = {}
        self.headings = []
        self.heading = None

    def handle_starttag(self, tag, attrs):
        if tag == 'meta':
            attrs = dict(attrs)
            if attrs.get('content'):
                self.meta.setdefault((attrs.get('name') or attrs.get('property') or '').casefold(), attrs['content'])
        if tag in {'h1', 'h2', 'h3', 'h4'}:
            self.heading = []

    def handle_data(self, text):
        if self.heading is not None:
            self.heading.append(text)

    def handle_endtag(self, tag):
        if tag in {'h1', 'h2', 'h3', 'h4'} and self.heading is not None:
            self.headings.append(' '.join(self.heading))
            self.heading = None


def read_journal_html(body, *, title, doi):
    page = _JournalHTML()
    page.feed(body.decode('utf-8', errors='replace'))
    page.close()
    doi = normalize_doi(doi)
    identified = bool(doi and any(
        doi == normalize_doi(page.meta.get(field)) for field in ('citation_doi', 'dc.identifier', 'dc.identifier.doi')
    ))
    titles = [page.meta.get(field, '') for field in ('citation_title', 'dc.title', 'og:title')]
    key = title_key(title)
    if not identified and not (key and any(key in title_key(value) for value in titles + page.headings[:2])):
        return None
    parsed = benchmark_arxiv.read_html(body)
    if parsed is None:
        parsed = benchmark_arxiv.read_html(re.sub(rb'<(/?)main(?=[\s>])', rb'<\1article', body, flags=re.I))
    sections = {match['section'].casefold() for match in _BODY_SECTIONS.finditer(parsed[0])} if parsed else set()
    if (parsed and len(parsed[0].split()) >= 350 and len(sections) >= 2
            and sections & {'method', 'methods', 'materials and methods', 'experiment', 'experiments', 'result', 'results'}):
        return parsed
    return None
