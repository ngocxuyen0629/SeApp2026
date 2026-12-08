"""Read structured, unversioned arXiv preprints from ar5iv."""
import asyncio
import re
from dataclasses import dataclass
from html.parser import HTMLParser

import httpx

from app.core.paper_identity import arxiv_id, normalize_doi, title_key

_BASE = "https://ar5iv.labs.arxiv.org/html/"
_MAX_HTML_BYTES = 2 * 1024 * 1024
_SECTION_CLASSES = {"ltx_section", "ltx_subsection", "ltx_subsubsection", "ltx_appendix"}
_BREAKS = {"p", "div", "li", "tr", "td", "th", "br"}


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
    # ar5iv may serve the same conversion at different versioned URLs.
    if re.search(r"v\d+$", identifier, re.I) or not title_key(title):
        return None
    url = f"{_BASE}{identifier}"
    body = bytearray()
    try:
        async with asyncio.timeout(5), httpx.AsyncClient(timeout=5) as client:
            async with client.stream("GET", url, follow_redirects=False) as response:
                if response.status_code != 200 or "text/html" not in response.headers.get("content-type", ""):
                    return None
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > _MAX_HTML_BYTES:
                        return None
    except (TimeoutError, httpx.HTTPError):
        return None
    article = _Article()
    article.feed(body.decode("utf-8", errors="replace"))
    prefix = f"[{identifier}]"
    document_title = "".join(article.title).strip()
    if not document_title.casefold().startswith(prefix.casefold()):
        return None
    if title_key(document_title[len(prefix):]) != title_key(title):
        return None
    sections = []
    anchors = set()
    for anchor, heading_parts, text_parts in article.sections:
        heading = " ".join("".join(heading_parts).split())
        text = " ".join("".join(text_parts).split())
        if heading and text and anchor not in anchors:
            sections.append(HtmlSection(f"HTML · {heading}", f"{url}#{anchor}", text))
            anchors.add(anchor)
    return HtmlDocument(sections, f"https://arxiv.org/pdf/{identifier}") if sections else None
