"""Open-access PDF lookup, download, and text extraction shared by paper workflows."""
import ipaddress
import logging
import re
import socket
from urllib.parse import quote, urlparse

import httpx
from pdf_reader import PdfText, extract_pdf_text

from .config import settings
from .paper_identity import arxiv_id

log = logging.getLogger(__name__)

MAX_PDF_BYTES = 25 * 1024 * 1024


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
    if not is_public_http_url(url):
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


async def fetch_full_text(doi: str | None, source_url: str | None) -> PdfText | None:
    """Best effort: returns None whenever no readable open-access PDF is found."""
    try:
        async with httpx.AsyncClient(timeout=30, headers={"User-Agent": "Scholia/0.1"}) as client:
            url = await resolve_pdf_url(client, doi, source_url)
            if not url:
                return None
            pdf = await download_pdf(client, url)
            if not pdf:
                return None
        document = extract_pdf_text(pdf)
        return document if len(document.text) > 2000 else None
    except Exception as e:  # network, parsing or PDF errors must not fail the analysis
        log.warning("full text unavailable: %s", e)
        return None
