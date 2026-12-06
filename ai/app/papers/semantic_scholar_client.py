"""Semantic Scholar adapter: fetch + normalize papers into PaperMetadata.

Handles the free-tier rate limit (1 request/second) with bounded retry
and an in-process cache for repeated (query, per_page, page) calls.
"""
import asyncio
import json
import os
from datetime import date, timezone
from email.utils import parsedate_to_datetime
from math import isfinite
from threading import Lock
from time import monotonic, time
from urllib.parse import quote

import httpx

from .schemas import PaperMetadata

DEFAULT_BASE_URL = "https://api.semanticscholar.org"
FIELDS = "title,authors,year,venue,abstract,externalIds,url,citationCount"
BENCHMARK_FIELDS = FIELDS + ",publicationDate,openAccessPdf"
_rate_lock = Lock()
# shortcut: share the gate inside the single AI worker. Coordinate across processes if the service runs multiple replicas.
_next_request = 0.0


class SemanticScholarBusy(httpx.RequestError):
    def __init__(self):
        super().__init__("Semantic Scholar is temporarily busy. Please try again shortly.")


def _retry_delay(value: str, fallback: float) -> float:
    if value.isascii() and value.isdecimal():
        delay = float(value)
        return delay if isfinite(delay) else fallback
    try:
        retry_at = parsedate_to_datetime(value)
    except ValueError:
        return fallback
    if retry_at.tzinfo is None:
        retry_at = retry_at.replace(tzinfo=timezone.utc)
    return max(0, retry_at.timestamp() - time())


async def _wait_for_slot(deadline: float) -> float:
    global _next_request
    while True:
        with _rate_lock:
            now = monotonic()
            remaining = deadline - now
            delay = _next_request - now
            if remaining <= max(delay, 0):
                raise SemanticScholarBusy()
            if delay <= 0:
                _next_request = now + 1
                return remaining
        await asyncio.sleep(delay)


class SemanticScholarClient:
    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        per_page: int = 100,
        timeout: float = 30.0,
    ) -> None:
        base = (base_url or os.getenv("SEMANTIC_SCHOLAR_BASE_URL", DEFAULT_BASE_URL)).rstrip("/")
        # Accept both "https://api.semanticscholar.org" and
        # "https://api.semanticscholar.org/graph/v1" as configured base URLs.
        if base.endswith("/graph/v1"):
            base = base[: -len("/graph/v1")]
        self.base_url = base
        self.api_key = api_key if api_key is not None else os.getenv("SEMANTIC_SCHOLAR_API_KEY", "")
        self.per_page = per_page
        self.timeout = timeout
        self._cache: dict[tuple, list[PaperMetadata]] = {}

    async def request(self, client, method, path, *, params, body=None):
        global _next_request
        headers = {"x-api-key": self.api_key} if self.api_key else {}
        options = {"params": params, "headers": headers}
        if body is not None:
            options["json"] = body
        deadline = monotonic() + self.timeout
        for attempt in range(3):
            remaining = await _wait_for_slot(deadline)
            try:
                async with asyncio.timeout(remaining):
                    response = await getattr(client, method.lower())(f"{self.base_url}{path}", **options)
            except TimeoutError as exc:
                raise httpx.TimeoutException("Semantic Scholar request exceeded its time budget") from exc
            if response.status_code != 429:
                return response
            delay = _retry_delay(response.headers.get("retry-after", "").strip(), 1.1 * 2**attempt)
            with _rate_lock:
                _next_request = max(_next_request, monotonic() + delay)
        raise SemanticScholarBusy()

    async def search(self, query: str, per_page: int = 0, page: int = 1, *,
                     from_publication_date: date | None = None, newest=False,
                     most_cited=False, min_citations: int | None = None) -> list[PaperMetadata]:
        pp = per_page or self.per_page
        pg = page or 1
        offset = max(0, (pg - 1) * pp)

        cache_key = (query, pp, pg, from_publication_date, newest, most_cited, min_citations)
        if cache_key in self._cache:
            return list(self._cache[cache_key])

        params = {"query": query, "limit": pp, "offset": offset, "fields": FIELDS}
        if from_publication_date:
            params["publicationDateOrYear"] = f"{from_publication_date.isoformat()}:"
        if min_citations is not None:
            params["minCitationCount"] = min_citations

        async with httpx.AsyncClient(timeout=self.timeout) as client:
            if newest or most_cited:
                params.pop("limit")
                params.pop("offset")
                params["sort"] = "publicationDate:desc" if newest else "citationCount:desc"
                rows = []
                while len(rows) < offset + pp:
                    r = await self.request(client, "GET", "/graph/v1/paper/search/bulk", params=params)
                    r.raise_for_status()
                    data = r.json()
                    rows.extend(data.get("data") or [])
                    token = data.get("token")
                    if not token or token == params.get("token") or not data.get("data"):
                        break
                    params["token"] = token
                rows = rows[offset:offset + pp]
            else:
                r = await self.request(client, "GET", "/graph/v1/paper/search", params=params)
                r.raise_for_status()
                rows = r.json().get("data") or []
        out = [self._to_metadata(p) for p in rows if p.get("paperId") and p.get("title")]
        if len(self._cache) >= 128:
            self._cache.pop(next(iter(self._cache)))
        self._cache[cache_key] = list(out)
        return out

    async def get(self, external_id: str) -> PaperMetadata | None:
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            r = await self.request(client, "GET", f"/graph/v1/paper/{quote(external_id, safe='')}", params={"fields": FIELDS})
            if r.status_code == 404:
                return None
            r.raise_for_status()
            paper = r.json()
        return self._to_metadata(paper) if paper else None

    async def related(self, external_id: str, relation: str, limit: int) -> list[PaperMetadata]:
        field = "citingPaper" if relation == "citations" else "citedPaper"
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            r = await self.request(client, "GET", f"/graph/v1/paper/{quote(external_id, safe='')}/{relation}",
                                   params={"fields": FIELDS, "limit": limit})
            if r.status_code == 404:
                return []
            r.raise_for_status()
        return [self._to_metadata(row[field]) for row in r.json().get("data", [])[:limit]
                if row.get(field) and row[field].get("paperId")]

    async def recommend(self, positive_ids: list[str], negative_ids: list[str], limit: int) -> list[PaperMetadata]:
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            # Recommendations requires native paper IDs; resolve cross-source DOI seeds in one batch.
            identifiers = positive_ids + negative_ids
            if any(identifier.startswith("DOI:") for identifier in identifiers):
                r = await self.request(client, "POST", "/graph/v1/paper/batch", params={"fields": "paperId"},
                                       body={"ids": identifiers})
                r.raise_for_status()
                resolved = r.json()
                if len(resolved) != len(identifiers) or any(not p or not p.get("paperId") for p in resolved):
                    raise LookupError("Recommendation seed not indexed")
                ids = [p["paperId"] for p in resolved]
                positive_ids, negative_ids = ids[:len(positive_ids)], ids[len(positive_ids):]
                if set(positive_ids) & set(negative_ids):
                    raise LookupError("Conflicting recommendation seeds")
            r = await self.request(client, "POST", "/recommendations/v1/papers/",
                                   params={"fields": FIELDS, "limit": limit},
                                   body={"positivePaperIds": positive_ids, "negativePaperIds": negative_ids})
            r.raise_for_status()
        return [self._to_metadata(p) for p in r.json().get("recommendedPapers", [])[:limit]
                if p.get("paperId")]

    def _to_metadata(self, p: dict) -> PaperMetadata:
        authors = [a.get("name") for a in (p.get("authors") or []) if a.get("name")]
        doi = (p.get("externalIds") or {}).get("DOI")
        return PaperMetadata(
            source_provider="semanticscholar",
            external_id=p.get("paperId"),
            title=p.get("title"),
            authors=authors,
            publication_year=p.get("year"),
            venue=p.get("venue"),
            doi=doi,
            source_url=p.get("url"),
            abstract_text=p.get("abstract"),
            citation_count=p.get("citationCount"),
            metadata_json=json.dumps(p),
        )
