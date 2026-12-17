"""Look up a public entity with one bounded search request."""

import asyncio
from html import unescape
import re
from collections.abc import Iterable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx
from pydantic import ValidationError

from .models import Settings, WebLookupRequest, WebSource


PUBLIC_QUALIFIERS = {
    "benchmark", "dataset", "model", "software", "library", "paper", "release",
    "phiên bản", "mô hình", "bộ dữ liệu", "công cụ", "thư viện", "bài báo",
}
PRIVATE_CONTEXT = re.compile(
    r"\b(?:nội bộ|riêng tư|bí mật|tự thu|chưa công bố|internal|private|confidential|unpublished)\b",
    re.IGNORECASE,
)
EXTERNAL_LINK = re.compile(r"(?i)(?:\b(?:https?\s*:|mailto\s*:|www\.)|\]\s*[\[(]|<\s*//)")
_TRACKING_PARAMS = {"fbclid", "gclid", "mc_cid", "mc_eid"}
_AUTHORITATIVE_HOSTS = {
    "arxiv.org", "aclanthology.org", "openreview.net", "github.com",
    "huggingface.co", "paperswithcode.com", "wikipedia.org",
    "dl.acm.org", "ieeexplore.ieee.org", "nature.com", "science.org",
}
_DEPRIORITIZED_HOSTS = {"wikiwand.com"}
_MULTI_HIT_HOSTS = {"arxiv.org", "github.com"}


def canonicalize_url(url: str) -> str:
    try:
        parsed = urlsplit(url)
    except ValueError:
        return url
    if not parsed.scheme or not parsed.netloc:
        return url
    filtered = [
        (k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True)
        if not k.lower().startswith("utm_") and k.lower() not in _TRACKING_PARAMS
    ]
    return urlunsplit((
        parsed.scheme.lower(),
        parsed.netloc.lower(),
        parsed.path,
        urlencode(filtered, doseq=True),
        "",
    ))


def _host(url: str) -> str:
    try:
        return (urlsplit(url).hostname or "").lower().removeprefix("www.")
    except ValueError:
        return ""


def rank_sources(sources: list[WebSource], *, limit: int = 3) -> list[WebSource]:
    unique: list[WebSource] = []
    seen_urls: set[str] = set()
    for source in sources:
        clean_url = canonicalize_url(source.url)
        if clean_url in seen_urls:
            continue
        seen_urls.add(clean_url)
        unique.append(source.model_copy(update={"url": clean_url}) if clean_url != source.url else source)

    def score(item: tuple[int, WebSource]) -> tuple[int, int]:
        idx, source = item
        host = _host(source.url)
        priority = 0
        if (
            host in _AUTHORITATIVE_HOSTS
            or host.endswith((".edu", ".gov", ".github.io"))
            or host.startswith("docs.")
        ):
            priority -= 2
        if host in _DEPRIORITIZED_HOSTS or len(source.snippet) < 40:
            priority += 2
        return (priority, idx)

    selected: list[WebSource] = []
    host_counts: dict[str, int] = {}
    for _, source in sorted(enumerate(unique), key=score):
        host = _host(source.url)
        cap = 2 if host in _MULTI_HIT_HOSTS else 1
        if host_counts.get(host, 0) >= cap:
            continue
        host_counts[host] = host_counts.get(host, 0) + 1
        selected.append(source)
        if len(selected) >= limit:
            break
    return selected


def public_query(
    lookup: WebLookupRequest, latest_text: str, settings: Settings, previous_texts: Iterable[str] = (),
) -> str | None:
    term = lookup.term.strip()
    if (latest_text.lstrip().startswith("/") or PRIVATE_CONTEXT.search(latest_text)
            or not re.fullmatch(r"\w(?:[\w .+&'’()/-]{0,98}[\w+)])?", term)
            or term.casefold() in PUBLIC_QUALIFIERS or not lookup.question_dependency.strip()
            or len(term.split()) > 8):
        return None

    def appears(value, text=latest_text):
        return re.search(rf"(?<![\w-]){re.escape(value)}(?![\w-])", text, re.IGNORECASE)

    if not appears(term):
        return None
    if any(PRIVATE_CONTEXT.search(text) and appears(term, text) for text in previous_texts):
        return None
    if any(key and key.get_secret_value() in term for key in (settings.api_key, settings.web_search_api_key)):
        return None
    qualifiers = [
        word for word in lookup.public_disambiguators
        if word.casefold() in PUBLIC_QUALIFIERS and appears(word)
    ]
    return " ".join([f'"{term}"', *dict.fromkeys(qualifiers)])


def public_topic_query(
    query: str, latest_text: str, settings: Settings, previous_texts: Iterable[str] = (),
) -> str | None:
    cleaned = " ".join(query.split())
    if (not cleaned or len(cleaned) > 160 or len(cleaned.split()) > 10
            or latest_text.lstrip().startswith("/")
            or PRIVATE_CONTEXT.search(latest_text)
            or PRIVATE_CONTEXT.search(cleaned)
            or EXTERNAL_LINK.search(cleaned)):
        return None
    words = [word for word in re.findall(r"[\w-]+", cleaned) if len(word) >= 2]
    for text in previous_texts:
        if PRIVATE_CONTEXT.search(text) and any(
            re.search(rf"(?<![\w-]){re.escape(word)}(?![\w-])", text, re.IGNORECASE)
            for word in words
        ):
            return None
    if any(key and key.get_secret_value() in cleaned for key in (settings.api_key, settings.web_search_api_key)):
        return None
    return cleaned


class TavilyWebSearch:
    endpoint = "https://api.tavily.com/search"

    def __init__(self, api_key: str | None):
        self.api_key = api_key

    async def search(self, query: str, *, exact_match: bool = True) -> list[WebSource]:
        headers = (
            {"Authorization": f"Bearer {self.api_key}"} if self.api_key
            else {"X-Tavily-Access-Mode": "keyless"}
        )
        fetch_limit = 3 if exact_match else 5
        async with asyncio.timeout(3), httpx.AsyncClient(timeout=3, follow_redirects=False) as client:
            response = await client.post(self.endpoint, headers=headers, json={
                "query": query, "search_depth": "basic", "max_results": fetch_limit,
                "auto_parameters": False, "include_answer": False,
                "include_raw_content": False, "safe_search": True, "exact_match": exact_match,
            })
            response.raise_for_status()
            payload = response.json()
        results = payload.get("results", []) if isinstance(payload, dict) else []
        if not isinstance(results, list):
            return []
        parsed_sources: list[WebSource] = []
        for result in results[:fetch_limit]:
            if not isinstance(result, dict):
                continue
            raw_url = result.get("url")
            clean_url = canonicalize_url(raw_url) if isinstance(raw_url, str) else raw_url
            try:
                source = WebSource(
                    title=_text(result.get("title"), 160), url=clean_url,
                    snippet=_text(result.get("content"), 400),
                )
            except ValidationError:
                continue
            parsed_sources.append(source)
        return rank_sources(parsed_sources, limit=3)


def _text(value, limit):
    if not isinstance(value, str):
        return ""
    return " ".join(re.sub(r"<[^>]*>", " ", unescape(value)).split())[:limit]
