"""Semantic Scholar adapter: fetch + normalize papers into PaperMetadata.

Handles the free-tier rate limit (1 request/second) with bounded retry
and an in-process cache for repeated (query, per_page, page) calls.
"""
import asyncio
import json
import os
import re
from datetime import date, timezone
from email.utils import parsedate_to_datetime
from math import isfinite
from threading import Lock
from time import monotonic, time
from urllib.parse import quote

import httpx

from ..core.config import settings
from ..core.paper_identity import arxiv_id
from .query_attempts import finish_attempt, start_attempt
from .schemas import PaperMetadata

DEFAULT_BASE_URL = "https://api.semanticscholar.org"
FIELDS = "title,authors,year,venue,abstract,externalIds,url,citationCount"
BENCHMARK_FIELDS = FIELDS + ",publicationDate,openAccessPdf"
_rate_lock = Lock()
# Direct mode uses this worker's gate; gateway mode uses the shared container's gate.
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
                _next_request = now + 1.1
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

    async def request(self, client, path, *, params):
        if gateway := settings.scholar_gateway_url.rstrip("/"):
            key = settings.clarification_service_key
            response = await client.get(
                f"{gateway}/semantic-scholar", params={**params, "path": path},
                headers={"X-Service-Key": key.get_secret_value() if key else "",
                         "X-Request-Timeout": str(self.timeout)},
            )
            if response.status_code == 429:
                raise SemanticScholarBusy()
            return response
        return await self.request_upstream(client, path, params=params)

    async def request_upstream(self, client, path, *, params, method="GET", body=None):
        global _next_request
        headers = {"x-api-key": self.api_key} if self.api_key else {}
        deadline = monotonic() + self.timeout
        for attempt in range(3):
            remaining = await _wait_for_slot(deadline)
            last_attempt = attempt == 2
            # Leave part of the request budget for recovery if the provider stalls.
            attempt_timeout = remaining if last_attempt else min(10, remaining / 2)
            try:
                async with asyncio.timeout(attempt_timeout):
                    response = await client.request(
                        method, f"{self.base_url}{path}", params=params, headers=headers, json=body,
                    )
            except TimeoutError as exc:
                if last_attempt:
                    raise httpx.TimeoutException("Semantic Scholar request exceeded its time budget") from exc
                continue
            except (httpx.NetworkError, httpx.TimeoutException, httpx.RemoteProtocolError):
                if last_attempt:
                    raise
                continue
            if response.status_code not in {429, 500, 502, 503, 504}:
                return response
            if last_attempt and response.status_code != 429:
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
        params = {"query": query, "limit": pp, "offset": offset, "fields": FIELDS}
        if from_publication_date:
            params["publicationDateOrYear"] = f"{from_publication_date.isoformat()}:"
        if min_citations is not None:
            params["minCitationCount"] = min_citations

        if newest or most_cited:
            params["sort"] = "publicationDate:desc" if newest else "citationCount:desc"
        attempt = start_attempt("semanticscholar", query, **{
            key: params[key] for key in ("publicationDateOrYear", "minCitationCount", "sort") if key in params
        })
        if cache_key in self._cache:
            return finish_attempt(attempt, list(self._cache[cache_key]), cached=True)

        async with httpx.AsyncClient(timeout=self.timeout) as client:
            if newest or most_cited:
                params.pop("limit")
                params.pop("offset")
                rows = []
                while len(rows) < offset + pp:
                    r = await self.request(client, "/graph/v1/paper/search/bulk", params=params)
                    r.raise_for_status()
                    data = r.json()
                    rows.extend(data.get("data") or [])
                    token = data.get("token")
                    if not token or token == params.get("token") or not data.get("data"):
                        break
                    params["token"] = token
                rows = rows[offset:offset + pp]
            else:
                r = await self.request(client, "/graph/v1/paper/search", params=params)
                r.raise_for_status()
                rows = r.json().get("data") or []
        out = [self._to_metadata(p) for p in rows if p.get("paperId") and p.get("title")]
        if len(self._cache) >= 128:
            self._cache.pop(next(iter(self._cache)))
        self._cache[cache_key] = list(out)
        return finish_attempt(attempt, out)

    async def get(self, external_id: str) -> PaperMetadata | None:
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            r = await self.request(client, f"/graph/v1/paper/{quote(external_id, safe='')}", params={"fields": FIELDS})
            if r.status_code == 404:
                return None
            r.raise_for_status()
            paper = r.json()
        return self._to_metadata(paper) if paper else None

    def _to_metadata(self, p: dict) -> PaperMetadata:
        authors = [a.get("name") for a in (p.get("authors") or []) if a.get("name")]
        identifiers = p.get("externalIds") or {}
        doi = identifiers.get("DOI")
        if not doi and (identifier := arxiv_id(identifiers.get("ArXiv"))):
            # The arXiv DOI identifies the work; keep the original versioned ID in metadata.
            doi = "10.48550/arXiv." + re.sub(r"v\d+$", "", identifier, flags=re.I)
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
