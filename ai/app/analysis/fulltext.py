"""Finds an open-access PDF for a paper and extracts its text."""
import ipaddress
import logging
import re
import socket
from urllib.parse import quote, urlparse

import httpx
import pymupdf

from ..core.config import settings
from ..core.paper_identity import arxiv_id

log = logging.getLogger(__name__)

MAX_PDF_BYTES = 25 * 1024 * 1024
_REFS = re.compile(r"\n\s*(?:\d+\.?\s*)?(references|bibliography|tài liệu tham khảo)\s*\n", re.I)


def _is_public_http_url(url: str) -> bool:
    """Blocks non-http(s) and private/loopback targets so the service cannot be used for SSRF."""
    p = urlparse(url)
    if p.scheme not in ("http", "https") or not p.hostname:
        return False
    try:
        infos = socket.getaddrinfo(p.hostname, p.port or (443 if p.scheme == "https" else 80))
    except socket.gaierror:
        return False
    return all(ipaddress.ip_address(i[4][0]).is_global for i in infos)


async def resolve_pdf_url(client: httpx.AsyncClient, doi: str | None, source_url: str | None) -> str | None:
    if source_url and urlparse(source_url).path.lower().endswith(".pdf"):
        return source_url
    if identifier := arxiv_id(source_url) or arxiv_id(doi):
        return f"https://arxiv.org/pdf/{identifier}"
    if doi:
        bare = re.sub(r"^https?://(dx\.)?doi\.org/", "", doi.strip(), flags=re.I)
        r = await client.get(f"{settings.openalex_base_url}/works/doi:{quote(bare, safe='/')}")
        if r.status_code == 200:
            w = r.json()
            loc = w.get("best_oa_location") or {}
            return loc.get("pdf_url") or (w.get("open_access") or {}).get("oa_url")
    return None


async def download_pdf(client: httpx.AsyncClient, url: str) -> bytes | None:
    if not _is_public_http_url(url):
        return None
    buf = bytearray()
    async with client.stream("GET", url, follow_redirects=True) as r:
        if r.status_code != 200:
            return None
        async for part in r.aiter_bytes():
            buf += part
            if len(buf) > MAX_PDF_BYTES:
                return None
    return bytes(buf) if buf[:5] == b"%PDF-" else None


def extract_text(pdf: bytes) -> str:
    """Plain text of the PDF without the reference list (it carries no claims about the paper itself)."""
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        text = "\n".join(page.get_text() for page in doc)
    return clean_pdf_text(text)


def clean_pdf_text(text: str) -> str:
    text = re.sub(r"-\n(?=[a-z])", "", text)  # de-hyphenate line breaks
    text = re.sub(r"[ \t]+", " ", text)
    matches = list(_REFS.finditer(text))
    if matches and matches[-1].start() > len(text) * 0.4:
        text = text[: matches[-1].start()]
    return text.strip()


async def fetch_full_text(doi: str | None, source_url: str | None) -> str | None:
    """Best effort: returns None whenever no readable open-access PDF is found."""
    try:
        async with httpx.AsyncClient(timeout=30, headers={"User-Agent": "SEApp/0.1"}) as client:
            url = await resolve_pdf_url(client, doi, source_url)
            if not url:
                return None
            pdf = await download_pdf(client, url)
            if not pdf:
                return None
        text = extract_text(pdf)
        return text if len(text) > 2000 else None
    except Exception as e:  # network, parsing or PDF errors must not fail the analysis
        log.warning("full text unavailable: %s", e)
        return None
