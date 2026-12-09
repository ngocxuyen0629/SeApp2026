"""Read structured, unversioned arXiv preprints from ar5iv."""
import asyncio
import logging
import re
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from math import isfinite
from random import uniform

import httpx

from app.core.config import settings
from app.core.paper_identity import arxiv_id, normalize_doi, title_key
from app.core.processed_paper_store import load_source, save_source, source_key

_BASE = "https://ar5iv.labs.arxiv.org/html/"
_BUDGET_SECONDS = 10
_ATTEMPT_SECONDS = 5
_START_INTERVAL_SECONDS = 1
_MAX_HTML_BYTES = 2 * 1024 * 1024
_SECTION_CLASSES = {"ltx_section", "ltx_subsection", "ltx_subsubsection", "ltx_appendix"}
_BREAKS = {"p", "div", "li", "tr", "td", "th", "br"}
log = logging.getLogger(__name__)


def is_unversioned_id(value: str) -> bool:
    # ar5iv may serve the same conversion at different versioned URLs.
    return arxiv_id(value) == value and not re.search(r"v\d+$", value, re.I)


def _retry_after(value: str | None) -> float | None:
    if not value:
        return None
    try:
        if value.isascii() and value.isdecimal():
            seconds = float(value)
            return seconds if isfinite(seconds) else None
        date = parsedate_to_datetime(value)
        if date.tzinfo is None:
            date = date.replace(tzinfo=timezone.utc)
        return max(0, (date - datetime.now(timezone.utc)).total_seconds())
    except (ValueError, TypeError, OverflowError):
        return None


async def _html_body(response: httpx.Response, identifier: str) -> bytes | None:
    if response.status_code != 200 or "text/html" not in response.headers.get("content-type", "").lower():
        log.warning("ar5iv unavailable id=%s http=%s content_type=%s",
                    identifier, response.status_code, response.headers.get("content-type"))
        return None
    body = bytearray()
    async for chunk in response.aiter_bytes():
        body.extend(chunk)
        if len(body) > _MAX_HTML_BYTES:
            log.warning("ar5iv unavailable id=%s reason=body_size_limit", identifier)
            return None
    if not body:
        log.warning("ar5iv unavailable id=%s reason=empty_body", identifier)
        return None
    return bytes(body)


class Ar5ivFetcher:
    """Serialize and pace requests from one gateway worker."""

    def __init__(self):
        self._queue = asyncio.Lock()
        self._next_start = 0.0

    async def fetch(self, client: httpx.AsyncClient, identifier: str) -> bytes | None:
        if not is_unversioned_id(identifier):
            return None
        clock = asyncio.get_running_loop()
        try:
            async with asyncio.timeout(_BUDGET_SECONDS) as budget, self._queue:
                for attempt in range(2):
                    if self._next_start >= budget.when():
                        log.warning("ar5iv unavailable id=%s reason=cooldown_exceeds_budget", identifier)
                        return None
                    while (wait := self._next_start - clock.time()) > 0:
                        await asyncio.sleep(wait)
                    self._next_start = clock.time() + _START_INTERVAL_SECONDS
                    retry_after = None
                    try:
                        async with asyncio.timeout(_ATTEMPT_SECONDS), client.stream(
                            "GET", f"{_BASE}{identifier}", follow_redirects=False,
                        ) as response:
                            if response.status_code not in (429, 503):
                                return await _html_body(response, identifier)
                            retry_after = _retry_after(response.headers.get("Retry-After"))
                            log.warning("ar5iv transient id=%s attempt=%s http=%s retry_after=%s",
                                        identifier, attempt + 1, response.status_code, retry_after)
                    except (TimeoutError, httpx.TransportError) as error:
                        log.warning("ar5iv transient id=%s attempt=%s reason=%s", identifier, attempt + 1, type(error).__name__)
                    delay = retry_after if retry_after is not None else 2**attempt + uniform(0, 0.25)
                    self._next_start = max(self._next_start, clock.time() + delay)
        except (TimeoutError, httpx.HTTPError) as error:
            log.warning("ar5iv unavailable id=%s reason=%s", identifier, type(error).__name__)
        return None


_local_fetcher = Ar5ivFetcher()


async def _download_html(identifier: str) -> bytes | None:
    gateway = settings.scholar_gateway_url.rstrip("/")
    try:
        async with httpx.AsyncClient(timeout=_BUDGET_SECONDS + 1) as client:
            if not gateway:
                return await _local_fetcher.fetch(client, identifier)
            key = settings.clarification_service_key
            async with asyncio.timeout(_BUDGET_SECONDS + 1), client.stream(
                "GET", f"{gateway}/ar5iv/html", params={"identifier": identifier},
                headers={"X-Service-Key": key.get_secret_value() if key else ""},
                follow_redirects=False,
            ) as response:
                return await _html_body(response, identifier)
    except (TimeoutError, httpx.HTTPError) as error:
        log.warning("ar5iv gateway unavailable id=%s reason=%s", identifier, type(error).__name__)
        return None


@dataclass
class HtmlSection:
    location: str
    url: str
    text: str


@dataclass
class HtmlDocument:
    sections: list[HtmlSection]
    pdf_url: str

    @property
    def text(self) -> str:
        return "\n\n".join(section.text for section in self.sections)


class _Article(HTMLParser):
    def __init__(self):
        super().__init__()
        self.title = []
        self.sections = []
        self.stack = []
        self.in_title = False
        self.heading = None
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.hidden += 1
        if tag == "title":
            self.in_title = True
        if tag == "section":
            attrs = dict(attrs)
            anchor = attrs.get("id") or ""
            if re.fullmatch(r"[A-Za-z0-9_.:-]+", anchor) and _SECTION_CLASSES.intersection(
                (attrs.get("class") or "").split()
            ):
                section = (anchor, [], [])
                self.sections.append(section)
                self.stack.append(section)
            else:
                self.stack.append(None)
        if self.stack and self.stack[-1]:
            if tag in {"h2", "h3", "h4", "h5", "h6"}:
                self.heading = tag
            if tag in _BREAKS:
                self.stack[-1][2].append(" ")

    def handle_endtag(self, tag):
        if tag in {"script", "style"} and self.hidden:
            self.hidden -= 1
        if tag == "title":
            self.in_title = False
        if tag == self.heading:
            self.heading = None
        if self.stack and self.stack[-1] and tag in _BREAKS:
            self.stack[-1][2].append(" ")
        if tag == "section" and self.stack:
            self.stack.pop()
            self.heading = None

    def handle_data(self, data):
        if self.hidden:
            return
        if self.in_title:
            self.title.append(data)
        if self.stack and self.stack[-1]:
            self.stack[-1][1 if self.heading else 2].append(data)


async def fetch_ar5iv(doi: str | None, source_url: str | None, title: str) -> HtmlDocument | None:
    """Return quotable HTML from a compatible arXiv record, never from a different DOI."""
    doi = normalize_doi(doi)
    doi_id = arxiv_id(doi) if doi.startswith("10.48550/arxiv.") else None
    url_id = arxiv_id(source_url)
    identifier = doi_id or url_id
    if not identifier or (doi and not doi_id) or (doi_id and url_id and doi_id != url_id):
        return None
    expected_title = title_key(title)
    if not is_unversioned_id(identifier) or not expected_title:
        return None
    url = f"{_BASE}{identifier}"
    key = source_key(identifier, expected_title)
    if cached := await load_source("html", key):
        return HtmlDocument([HtmlSection(**section) for section in cached["sections"]], cached["pdf_url"])
    body = await _download_html(identifier)
    if not body:
        return None
    article = _Article()
    article.feed(body.decode("utf-8", errors="replace"))
    prefix = f"[{identifier}]"
    document_title = "".join(article.title).strip()
    if not document_title.casefold().startswith(prefix.casefold()):
        log.warning("ar5iv unavailable id=%s reason=id_mismatch", identifier)
        return None
    if title_key(document_title[len(prefix):]) != expected_title:
        log.warning("ar5iv unavailable id=%s reason=title_mismatch", identifier)
        return None
    sections = []
    anchors = set()
    for anchor, heading_parts, text_parts in article.sections:
        heading = " ".join("".join(heading_parts).split())
        text = " ".join("".join(text_parts).split())
        if heading and text and anchor not in anchors:
            sections.append(HtmlSection(f"HTML · {heading}", f"{url}#{anchor}", text))
            anchors.add(anchor)
    if not sections:
        log.warning("ar5iv unavailable id=%s reason=no_structured_sections", identifier)
        return None
    document = HtmlDocument(sections, f"https://arxiv.org/pdf/{identifier}")
    await save_source(f"arxiv:{identifier}", "html", key, url, asdict(document))
    return document
