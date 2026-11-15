"""Semantic Scholar adapter: fetch + normalize papers into PaperMetadata.

Handles the free-tier rate limit (1 request/second) with bounded retry
and an in-process cache for repeated (query, per_page, page) calls.
"""
import asyncio
import json
import os
from urllib.parse import quote

import httpx

from .models import PaperMetadata

DEFAULT_BASE_URL = "https://api.semanticscholar.org"
FIELDS = "title,authors,year,venue,abstract,externalIds,url,citationCount"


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
        self._cache: dict[str, list[PaperMetadata]] = {}

    async def search(self, query: str, per_page: int = 0, page: int = 1) -> list[PaperMetadata]:
        pp = per_page or self.per_page
        pg = page or 1
        offset = max(0, (pg - 1) * pp)

        cache_key = f"{query}|{pp}|{pg}"
        if cache_key in self._cache:
            return list(self._cache[cache_key])

        headers = {"x-api-key": self.api_key} if self.api_key else {}
        params = {"query": query, "limit": pp, "offset": offset, "fields": FIELDS}

        last_error: Exception | None = None
        for attempt in range(1, 4):
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                r = await client.get(
                    f"{self.base_url}/graph/v1/paper/search", params=params, headers=headers
                )
            if r.status_code == 429:
                last_error = httpx.HTTPStatusError(
                    "429 Too Many Requests", request=r.request, response=r
                )
                if attempt < 3:
                    await asyncio.sleep(1.1 * attempt)
                    continue
                raise last_error
            r.raise_for_status()
            out = [self._to_metadata(p) for p in r.json().get("data", []) or []]
            self._cache[cache_key] = list(out)
            return out
        raise last_error  # pragma: no cover - defensive

    async def get(self, external_id: str) -> PaperMetadata | None:
        headers = {"x-api-key": self.api_key} if self.api_key else {}
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            r = await client.get(
                f"{self.base_url}/graph/v1/paper/{quote(external_id, safe='')}",
                params={"fields": FIELDS},
                headers=headers,
            )
            if r.status_code == 404:
                return None
            r.raise_for_status()
            paper = r.json()
        return self._to_metadata(paper) if paper else None

    async def related(self, external_id: str, relation: str, limit: int) -> list[PaperMetadata]:
        headers = {"x-api-key": self.api_key} if self.api_key else {}
        field = "citingPaper" if relation == "citations" else "citedPaper"
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            r = await client.get(
                f"{self.base_url}/graph/v1/paper/{quote(external_id, safe='')}/{relation}",
                params={"fields": FIELDS, "limit": limit}, headers=headers)
            if r.status_code == 404:
                return []
            r.raise_for_status()
        return [self._to_metadata(row[field]) for row in r.json().get("data", [])[:limit]
                if row.get(field) and row[field].get("paperId")]

    async def recommend(self, positive_ids: list[str], negative_ids: list[str], limit: int) -> list[PaperMetadata]:
        headers = {"x-api-key": self.api_key} if self.api_key else {}
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            # Recommendations requires native paper IDs; resolve cross-source DOI seeds in one batch.
            identifiers = positive_ids + negative_ids
            if any(identifier.startswith("DOI:") for identifier in identifiers):
                r = await client.post(f"{self.base_url}/graph/v1/paper/batch", params={"fields": "paperId"},
                    headers=headers, json={"ids": identifiers})
                r.raise_for_status()
                resolved = r.json()
                if len(resolved) != len(identifiers) or any(not p or not p.get("paperId") for p in resolved):
                    raise LookupError("Recommendation seed not indexed")
                ids = [p["paperId"] for p in resolved]
                positive_ids, negative_ids = ids[:len(positive_ids)], ids[len(positive_ids):]
                if set(positive_ids) & set(negative_ids):
                    raise LookupError("Conflicting recommendation seeds")
            r = await client.post(f"{self.base_url}/recommendations/v1/papers/",
                params={"fields": FIELDS, "limit": limit}, headers=headers,
                json={"positivePaperIds": positive_ids, "negativePaperIds": negative_ids})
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
