"""Bounded reads of public documents for profile benchmark verification."""

import asyncio
from dataclasses import dataclass
from html.parser import HTMLParser
from ipaddress import ip_address
import json
import re
import socket
from urllib.parse import urldefrag, urljoin

import httpx
import pymupdf

from ..analysis.fulltext import clean_pdf_text
from ..core.paper_identity import arxiv_id

_MAX_TEXT_BYTES = 2_000_000
_MAX_PDF_BYTES = 12_000_000
_SKIPPED_TAGS = {'script', 'style', 'noscript', 'svg', 'template'}
_CUES = re.compile(
    r'\b(?:benchmarks?|evaluat(?:e[ds]?|ion)|test(?:ed|ing) on|validation|test split|test set|gold answer|ground truth|'
    r'accuracy|calibration|decision cost|exact.match|final answer|'
    r'intersection.over.union|classscores|average\w*score|functional correctness)\b', re.I,
)
_EVAL = re.compile(r'evaluat|scor(?:e|ing)|metrics?|protocol|leaderboard|validation|eval', re.I)
_ACL_PAPER = re.compile(r'/(?:[A-Z]\d{2}-\d+|\d{4}\.[\w.-]+-\d+)(?:\.pdf)?/?$')
_PRINTED_URL = re.compile(r'(?<![\w.@])(?:https?://|www\.)[^\s<>"\[\]]+', re.I)
_SCORE_CODE = re.compile(r'\b(?:\w*(?:iou|accuracy|scoreaverage)\w*|(?:mean|average)\w*)\b', re.I)

def flatten(text):
    return ' '.join(text.split())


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
                                  'User-Agent': 'SEApp research evidence reader'},
                         extensions={'sni_hostname': url.raw_host.decode('ascii')})


async def fetch(client, url):
    try:
        async with asyncio.timeout(8):
            for _ in range(4):
                current = public_web_url(url)
                if not current or not (request := await _pinned_request(current)):
                    return None
                # Build each redirect from the public URL, never the pinned socket address.
                response = await client.send(request, stream=True, follow_redirects=False)
                try:
                    if response.is_redirect and (location := response.headers.get('location')):
                        url = urljoin(str(current), location)
                        continue
                    if not response.is_success or response.headers.get('content-encoding', 'identity').lower() != 'identity':
                        return None
                    media_type = response.headers.get('content-type', '').split(';', 1)[0].lower()
                    body = bytearray()
                    async for chunk in response.aiter_raw(chunk_size=65536):
                        body.extend(chunk)
                        limit = _MAX_PDF_BYTES if body.startswith(b'%PDF-') else _MAX_TEXT_BYTES
                        if len(body) > limit:
                            return None
                    return str(current), media_type, bytes(body)
                finally:
                    await response.aclose()
    except (TimeoutError, OSError, httpx.HTTPError, httpx.InvalidURL, ValueError):
        return None
    return None


@dataclass(frozen=True)
class Link:
    url: str
    label: str = ''


class _Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.links = []
        self.skip = None
        self.anchor = None
        self.paper = False

    def handle_starttag(self, tag, attrs):
        if self.skip:
            return
        if tag in _SKIPPED_TAGS:
            self.skip = tag
            return
        attrs = dict(attrs)
        if tag == 'a' and (href := attrs.get('href')):
            self.anchor = href, [attrs.get('aria-label') or attrs.get('title') or '']
        if tag == 'meta' and (value := attrs.get('content')):
            name = (attrs.get('name') or attrs.get('property') or '').lower()
            if name in ('citation_title', 'citation_journal_title', 'citation_conference_title'):
                self.paper = True
            if name in ('citation_title', 'citation_abstract', 'description', 'og:title', 'og:description'):
                self.parts.append(value)
            if name == 'citation_pdf_url':
                self.links.append(Link(value, 'Paper PDF'))

    def handle_endtag(self, tag):
        if tag == self.skip:
            self.skip = None
        if not self.skip and tag == 'a' and self.anchor:
            url, label = self.anchor
            self.links.append(Link(url, flatten(' '.join(label))))
            self.anchor = None

    def handle_data(self, data):
        if not self.skip and data.strip():
            self.parts.append(data)
            if self.anchor:
                self.anchor[1].append(data)


@dataclass
class Document:
    url: str
    text: str
    links: list[Link]
    paper: bool


def _parse(url, media_type, contents):
    if contents.startswith(b'%PDF-'):
        try:
            with pymupdf.open(stream=contents, filetype='pdf') as pdf:
                if pdf.needs_pass:
                    return None
                pages, links = [], []
                for page in pdf.pages(stop=min(25, pdf.page_count)):
                    pages.append(page.get_text()[:60_000])
                    for annotation in page.get_links():
                        target = annotation.get('uri')
                        if target and public_web_url(target):
                            label = page.get_textbox(annotation['from'])
                            links.append(Link(target, flatten(label)[:200]))
                text = flatten(clean_pdf_text('\n'.join(pages)))
                annotated = {source_key(link.url) for link in links}
                for match in _PRINTED_URL.finditer(text):
                    label = match[0].rstrip('.,;:!?)')
                    target = 'http://' + label if label.lower().startswith('www.') else label
                    if (parsed := public_web_url(target)) and (key := source_key(str(parsed))) not in annotated:
                        links.append(Link(str(parsed), label[:200]))
                        annotated.add(key)
                return Document(url, text, links, True)
        except (RuntimeError, ValueError):
            return None
    text = contents.decode('utf-8', errors='replace')
    if media_type in ('text/html', 'application/xhtml+xml'):
        if httpx.URL(url).host == 'github.com' and '/blob/' in httpx.URL(url).path and evaluation_code(url):
            if code := _github_code(text):
                return Document(url, flatten(code), [], False)
        page = _Page()
        page.feed(text)
        links = []
        for link in page.links:
            if len(link.url) > 1000 or link.url.startswith('#'):
                continue
            try:
                target = urldefrag(urljoin(url, link.url)).url
            except ValueError:
                continue
            if public_web_url(target):
                links.append(Link(target, link.label[:200]))
        return Document(url, flatten(' '.join(page.parts)), links, page.paper or _scholarly_url(url))
    if media_type.startswith('text/'):
        return Document(url, flatten(text), [], False)
    return None


def _scholarly_url(url):
    parsed = httpx.URL(url)
    return (bool(arxiv_id(url)) or
            parsed.host == 'aclanthology.org' and bool(_ACL_PAPER.fullmatch(parsed.path)) or
            parsed.host in ('openaccess.thecvf.com', 'www.cv-foundation.org') and '/html/' in parsed.path)


def _github_code(html):
    for match in re.finditer(r'<script\b[^>]*data-target="react-app\.embeddedData"[^>]*>(.*?)</script>', html, re.S):
        try:
            payload = json.loads(match[1])['payload']
            blob = payload.get('codeViewBlobLayoutRoute.StyledBlob') or payload.get('blob', {})
            lines = blob.get('rawLines')
            if isinstance(lines, list) and all(isinstance(line, str) for line in lines):
                return '\n'.join(lines)
        except (ValueError, KeyError, AttributeError, TypeError):
            continue
    return ''


def source_key(url):
    parsed = httpx.URL(url)
    return parsed.scheme, parsed.netloc, parsed.path, parsed.query


async def read(client, url):
    if (parsed := public_web_url(url)) and (loaded := await fetch(client, str(parsed))):
        return await asyncio.to_thread(_parse, *loaded)
    return None


def evaluation_code(url):
    if not (address := public_web_url(url)):
        return False
    return address.path.endswith(('.py', '.r', '.R', '.jl')) and bool(_EVAL.search(address.path.rsplit('/', 1)[-1]))


def code_repository(url):
    address = public_web_url(url)
    return bool(address and address.host == 'github.com' and len(address.path.strip('/').split('/')) == 2)


def evidence_windows(document, name, profile):
    text = document.text
    windows = [text[:3500]]
    cues = (re.compile(re.escape(name), re.I), _CUES) if name else (_CUES,)
    outcome = [word for word in re.findall(r'\b[A-Za-z]{3,}\b', profile['outcome_measure'])
               if word.lower() not in {'and', 'the', 'from', 'with', 'for', 'per', 'over', 'using'}]
    if outcome:
        cues = (re.compile(r'\b(?:' + '|'.join(outcome[:12]) + r')\b', re.I), *cues)
    if evaluation_code(document.url):
        cues = (_SCORE_CODE, *cues)
        # Quoted split values occur in evaluator paths and arguments.
        cues = (re.compile(r'["\x27](?:val(?:idation)?|dev|test|train)["\x27]', re.I), *cues)
    starts = [0]
    for cue in cues:
        for match in cue.finditer(text):
            start = max(0, match.start() - 180)
            if all(abs(start - previous) > 450 for previous in starts):
                starts.append(start)
                windows.append(text[start:match.end() + 420])
            if len(windows) >= 14:
                return windows
    return windows
