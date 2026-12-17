"""Look up a public entity with one bounded search request."""

import asyncio
from collections import OrderedDict
from html import unescape
import re
from collections.abc import Iterable
import threading
import time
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
    "semanticscholar.org", "scholar.google.com", "pubmed.ncbi.nlm.nih.gov",
    "springer.com", "sciencedirect.com", "jmlr.org",
    "proceedings.neurips.cc", "proceedings.mlr.press", "ojs.aaai.org",
    "pytorch.org", "tensorflow.org", "scikit-learn.org",
}
_DEPRIORITIZED_HOSTS = {
    "wikiwand.com", "quora.com", "reddit.com", "pinterest.com",
    "facebook.com", "twitter.com", "x.com", "linkedin.com",
    "youtube.com", "tiktok.com", "instagram.com",
    "brainly.com", "chegg.com", "coursehero.com",
}
_MULTI_HIT_HOSTS = {"arxiv.org", "github.com"}
_GENERIC_QUERY_WORDS = PUBLIC_QUALIFIERS | {
    "a", "an", "the", "in", "on", "of", "to", "for", "with", "and", "or", "by", "from",
    "vs", "as", "at", "is", "are", "be", "how", "what", "why", "which", "into", "about",
    "over", "under", "between", "using", "use", "based", "more", "details", "explain",
    "clarify", "elaborate", "tell", "data", "datasets", "models", "benchmarks", "libraries",
    "papers", "releases", "task", "tasks", "tool", "tools", "evaluation", "evaluate",
    "survey", "surveys", "research", "method", "methods", "system", "systems", "problem",
    "problems", "direction", "directions", "review", "overview", "analysis", "learning",
    "study", "studies", "approach", "approaches", "comparison", "compare", "open",
    "latest", "recent", "new", "best", "top", "ai", "ml", "nlp", "llm", "llms",
    "là", "của", "và", "cho", "về", "với", "các", "một", "trong", "này", "đó", "khi",
    "từ", "theo", "như", "để", "làm", "rõ", "định", "nghĩa", "thêm", "nữa", "gì", "nào",
    "sao", "thế", "vậy", "nhé", "nha", "giúp", "mình", "tôi", "bạn", "em", "anh", "chị",
    "muốn", "tìm", "hiểu", "nghiên", "cứu", "chủ", "đề", "hướng", "góc", "nhìn", "đi",
}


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


def _matches_host(host: str, domains: set[str]) -> bool:
    return bool(host) and any(host == domain or host.endswith(f".{domain}") for domain in domains)


def meaningful_tokens(text: str) -> list[str]:
    tokens: list[str] = []
    seen: set[str] = set()
    for word in re.findall(r"[\w-]+", text):
        folded = word.casefold()
        if folded in _GENERIC_QUERY_WORDS or folded in seen:
            continue
        if len(word) >= 3 or any(ch.isdigit() for ch in word) or "-" in word:
            seen.add(folded)
            tokens.append(word)
    return tokens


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
            _matches_host(host, _AUTHORITATIVE_HOSTS)
            or host.endswith((".edu", ".gov", ".github.io"))
            or host.startswith("docs.")
        ):
            priority -= 2
        if _matches_host(host, _DEPRIORITIZED_HOSTS) or len(source.snippet) < 40:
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
    words = meaningful_tokens(cleaned)
    for text in previous_texts:
        if PRIVATE_CONTEXT.search(text) and any(
            re.search(rf"(?<![\w-]){re.escape(word)}(?![\w-])", text, re.IGNORECASE)
            for word in words
        ):
            return None
    if any(key and key.get_secret_value() in cleaned for key in (settings.api_key, settings.web_search_api_key)):
        return None
    return cleaned


class WebSearchCache:
    def __init__(self, *, max_entries: int = 128, ttl_seconds: float = 600.0):
        self.max_entries = max_entries
        self.ttl_seconds = ttl_seconds
        self._lock = threading.Lock()
        self._entries: OrderedDict[tuple[bool, str, bool], tuple[float, tuple[WebSource, ...]]] = OrderedDict()

    @staticmethod
    def make_key(api_key: str | None, query: str, exact_match: bool) -> tuple[bool, str, bool]:
        return (bool(api_key), " ".join(query.casefold().split()), bool(exact_match))

    def get(self, key: tuple[bool, str, bool]) -> list[WebSource] | None:
        now = time.monotonic()
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            expires_at, sources = entry
            if now >= expires_at:
                del self._entries[key]
                return None
            self._entries.move_to_end(key)
            return list(sources)

    def set(self, key: tuple[bool, str, bool], sources: list[WebSource]) -> None:
        if not sources:
            return
        expires_at = time.monotonic() + self.ttl_seconds
        with self._lock:
            self._entries[key] = (expires_at, tuple(sources))
            self._entries.move_to_end(key)
            while len(self._entries) > self.max_entries:
                self._entries.popitem(last=False)


class TavilyWebSearch:
    endpoint = "https://api.tavily.com/search"

    def __init__(self, api_key: str | None):
        self.api_key = api_key
        self._cache: WebSearchCache | None = None
        self._reuse_client = False
        self._client: httpx.AsyncClient | None = None
        self._client_loop = None

    async def aclose(self) -> None:
        client, self._client, self._client_loop = self._client, None, None
        if client is not None and not client.is_closed:
            await client.aclose()

    async def search(self, query: str, *, exact_match: bool = True) -> list[WebSource]:
        cache_key = None
        if self._cache is not None:
            cache_key = WebSearchCache.make_key(self.api_key, query, exact_match)
            cached = self._cache.get(cache_key)
            if cached is not None:
                return cached
        headers = (
            {"Authorization": f"Bearer {self.api_key}"} if self.api_key
            else {"X-Tavily-Access-Mode": "keyless"}
        )
        fetch_limit = 3 if exact_match else 5
        request_body = {
            "query": query, "search_depth": "basic", "max_results": fetch_limit,
            "auto_parameters": False, "include_answer": False,
            "include_raw_content": False, "safe_search": True, "exact_match": exact_match,
        }
        if self._reuse_client:
            loop = asyncio.get_running_loop()
            if self._client is None or self._client.is_closed or self._client_loop is not loop:
                self._client = httpx.AsyncClient(timeout=3, follow_redirects=False)
                self._client_loop = loop
            async with asyncio.timeout(3):
                response = await self._client.post(self.endpoint, headers=headers, json=request_body)
        else:
            async with asyncio.timeout(3), httpx.AsyncClient(timeout=3, follow_redirects=False) as client:
                response = await client.post(self.endpoint, headers=headers, json=request_body)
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
        ranked = rank_sources(parsed_sources, limit=3)
        if self._cache is not None and cache_key is not None and ranked:
            self._cache.set(cache_key, ranked)
        return ranked


def _text(value, limit):
    if not isinstance(value, str):
        return ""
    return " ".join(re.sub(r"<[^>]*>", " ", unescape(value)).split())[:limit]
