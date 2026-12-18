"""Validate public queries and retrieve bounded web evidence."""

import asyncio
from collections import OrderedDict
from dataclasses import dataclass
from html.parser import HTMLParser
import hashlib
import unicodedata
import threading
import time
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit, urlunsplit

import httpx
from pydantic import ValidationError

from .models import WebSource


_TRACKING_PARAMS = {"fbclid", "gclid", "mc_cid", "mc_eid"}
MAX_QUERY_LENGTH = 160
MAX_QUERY_WORDS = 10
MAX_GROUNDING_SOURCES = 6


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


def source_id(source):
    return hashlib.sha256(canonicalize_url(source.url).encode()).hexdigest()[:16]


def merge_sources(result_groups, previous, *, limit=MAX_GROUNDING_SOURCES):
    """Cover each query before filling remaining slots by provider rank."""
    # Reused evidence must survive even when a new search fills every slot.
    result_groups = [*result_groups, previous]
    selected = {}
    excerpts = {}
    for rank in range(max(map(len, result_groups), default=0)):
        for group in result_groups:
            if rank >= len(group):
                continue
            source = group[rank]
            key = source_id(source)
            if key not in selected and len(selected) >= limit:
                continue
            selected.setdefault(key, source)
            # Different questions often retrieve different passages of the same page.
            passages = excerpts.setdefault(key, [])
            if source.snippet not in passages and len(passages) < 3:
                passages.append(source.snippet)
    return [
        source.model_copy(update={"snippet": "\n[…]\n".join(excerpts[key])})
        for key, source in selected.items()
    ]


def normalize_term(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def _identifier_parts(value):
    parts = "".join(char if char.isalnum() else " " for char in normalize_term(value)).split()
    return {part for part in parts if len(part) >= 3}


def contains_restricted_term(value, restrictions):
    normalized = normalize_term(value)
    parts = _identifier_parts(value)
    for term in restrictions:
        phrase = normalize_term(term)
        if phrase and (phrase in normalized or parts & _identifier_parts(phrase)):
            return True
    return False


def _valid_term(value):
    if not value or not any(char.isalnum() for char in value):
        return False
    if any(not (char.isalnum() or char.isspace() or char in ".-+'’&()") for char in value):
        return False
    for word in value.split():
        candidate = word.strip("().'’")
        if "." in candidate and urlsplit("//" + candidate).hostname:
            labels = candidate.split(".")
            if all(labels) and labels[-1].isalpha() and len(labels[-1]) >= 2:
                return False
    return True


@dataclass(frozen=True)
class PublicSearch:
    query: str
    subject: str
    reference: str | None
    prefer_primary: bool


def _search_tokens(value):
    # Retain dotted versions and separate letters from digits for identifiers in URL slugs.
    value = normalize_term(value)
    tokens = []
    token = []
    for index, char in enumerate(value):
        dotted_number = (
            char == "." and index > 0 and index + 1 < len(value)
            and value[index - 1].isdecimal() and value[index + 1].isdecimal()
        )
        if not char.isalnum() and not dotted_number:
            if token:
                tokens.append("".join(token))
                token.clear()
            continue
        if token and char.isalnum() and token[-1].isalpha() and char.isdecimal():
            tokens.append("".join(token))
            token.clear()
        token.append(char)
    if token:
        tokens.append("".join(token))
    return tuple(tokens)


def _contains_tokens(haystack, needle):
    return bool(needle) and any(
        haystack[i:i + len(needle)] == needle for i in range(len(haystack) - len(needle) + 1)
    )


def rank_sources(search, sources):
    """Rank within one information need before merging with other needs."""
    subject = set(_search_tokens(search.subject))
    identity = _search_tokens(search.reference) if search.reference else ()
    context_words = {word for word in subject if len(word) >= 3 and not word.isdecimal()}

    def rank(source):
        url = urlsplit(source.url)
        host = set(_search_tokens(url.hostname or ""))
        heading = _search_tokens(source.title)
        path = _search_tokens(unquote(url.path))
        excerpt = _search_tokens(source.snippet)
        if _contains_tokens(heading, identity) or _contains_tokens(path, identity):
            reference_match = 3
        elif identity and set(identity).issubset(host.union(heading, path)):
            reference_match = 2
        else:
            reference_match = int(_contains_tokens(excerpt, identity))
        relevant = len(subject.intersection((*heading, *path)))
        # A matching publisher hostname is a preference signal, not verification.
        publisher_match = len(context_words & host) if search.prefer_primary and relevant else 0
        return reference_match, publisher_match, relevant, source.score if source.score is not None else 0

    return sorted(sources, key=rank, reverse=True)


def public_queries(needs, latest, catalog, restrictions, secrets):
    """Build queries from validated public terms and, if needed, a public document preference."""
    if latest.text.lstrip().startswith("/"):
        return []
    restricted_phrases = {normalize_term(term) for term in restrictions}
    restricted_parts = set().union(*(_identifier_parts(term) for term in restricted_phrases))
    approved = {}
    for need in needs:
        terms = []
        for term in need.public_terms:
            if term.message_id == latest.id:
                source_text = latest.text
            elif term.source_id in catalog:
                source_text = catalog[term.source_id].title
            else:
                break
            quote = term.quote.strip()
            if quote not in source_text:
                break
            # Validate provenance before dropping sentence and title separators.
            cleaned = unicodedata.normalize("NFKC", quote).strip("?!。 ")
            if term.source_id:
                cleaned = cleaned.translate(str.maketrans("—–|·", "    "))
            cleaned = " ".join(cleaned.split())
            if not _valid_term(cleaned):
                break
            normalized = normalize_term(cleaned)
            if (any(phrase and phrase in normalized for phrase in restricted_phrases)
                    or _identifier_parts(cleaned) & restricted_parts):
                break
            terms.append(cleaned)
        else:
            subject = " ".join(dict.fromkeys(terms))
            reference = need.reference if need.reference and _contains_tokens(
                _search_tokens(subject), _search_tokens(need.reference)
            ) else None
            if need.prefer_primary and reference:
                # Reorder only verbatim terms that passed provenance checks.
                subject = " ".join(sorted(
                    dict.fromkeys(terms),
                    key=lambda term: normalize_term(term) != normalize_term(reference),
                ))
            primary_query = f"{subject} official specification"
            query = primary_query if (
                need.prefer_primary and len(primary_query) <= MAX_QUERY_LENGTH
                and len(primary_query.split()) <= MAX_QUERY_WORDS
            ) else subject
            normalized = normalize_term(query)
            if (subject and len(query) <= MAX_QUERY_LENGTH and len(query.split()) <= MAX_QUERY_WORDS
                    and not any(secret and normalize_term(secret) in normalized for secret in secrets)
                    and not any(phrase and phrase in normalized for phrase in restricted_phrases)):
                approved.setdefault(normalized, PublicSearch(query, subject, reference, need.prefer_primary))
    return list(approved.values())


class WebSearchCache:
    def __init__(self, *, max_entries: int = 128, ttl_seconds: float = 600.0):
        self.max_entries = max_entries
        self.ttl_seconds = ttl_seconds
        self._lock = threading.Lock()
        self._entries: OrderedDict[tuple[bool, str, bool], tuple[float, tuple[WebSource, ...]]] = OrderedDict()

    @staticmethod
    def make_key(api_key: str | None, query: str, prefer_primary: bool = False) -> tuple[bool, str, bool]:
        return bool(api_key), normalize_term(query), prefer_primary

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

    def cached(self, query, *, prefer_primary=False):
        return self._cache.get(WebSearchCache.make_key(self.api_key, query, prefer_primary)) if self._cache else None

    async def search(self, query: str, *, prefer_primary: bool = False) -> list[WebSource]:
        cache_key = None
        if self._cache is not None:
            cache_key = WebSearchCache.make_key(self.api_key, query, prefer_primary)
            cached = self._cache.get(cache_key)
            if cached is not None:
                return cached
        headers = (
            {"Authorization": f"Bearer {self.api_key}"} if self.api_key
            else {"X-Tavily-Access-Mode": "keyless"}
        )
        fetch_limit = 8
        request_body = {
            "query": query, "search_depth": "advanced" if prefer_primary else "basic", "max_results": fetch_limit,
            "auto_parameters": False, "include_answer": False,
            "include_raw_content": False, "safe_search": True, "exact_match": False,
        }
        if prefer_primary:
            request_body["chunks_per_source"] = 3
        timeout = 7 if prefer_primary else 5
        if self._reuse_client:
            loop = asyncio.get_running_loop()
            if self._client is None or self._client.is_closed or self._client_loop is not loop:
                self._client = httpx.AsyncClient(timeout=7, follow_redirects=False)
                self._client_loop = loop
            async with asyncio.timeout(timeout):
                response = await self._client.post(self.endpoint, headers=headers, json=request_body)
        else:
            async with asyncio.timeout(timeout), httpx.AsyncClient(timeout=7, follow_redirects=False) as client:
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
                    snippet=_text(result.get("content"), 1800 if prefer_primary else 800), score=_score(result.get("score")),
                )
            except ValidationError:
                continue
            parsed_sources.append(source)
        if self._cache is not None and cache_key is not None:
            self._cache.set(cache_key, parsed_sources)
        return parsed_sources


def _score(value):
    return float(value) if type(value) in {float, int} and 0 <= value <= 1 else None


class _ExcerptParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.hidden = None

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.hidden = tag

    def handle_endtag(self, tag):
        if tag == self.hidden:
            self.hidden = None

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def _text(value, limit):
    if not isinstance(value, str):
        return ""
    parser = _ExcerptParser()
    parser.feed(value)
    parser.close()
    return " ".join(" ".join(parser.parts).split())[:limit]
