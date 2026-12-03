"""OpenAlex adapter: fetch + normalize works into PaperMetadata."""
import json
import os
import re
from datetime import date
from urllib.parse import quote

import httpx

from ..core.config import settings
from .schemas import PaperMetadata
from ..core.paper_identity import source_identifier

DEFAULT_BASE_URL = "https://api.openalex.org"
_CITATIONS = re.compile(r"(?:^|\s)cites:(W[0-9]+)\s*$", re.I)


class OpenAlexClient:
    def __init__(
        self,
        base_url: str | None = None,
        per_page: int = 100,
        timeout: float = 30.0,
    ) -> None:
        self.base_url = (
            base_url or os.getenv("OPENALEX_BASE_URL", DEFAULT_BASE_URL)
        ).rstrip("/")
        self.per_page = per_page
        self.timeout = timeout

    def _client(self):
        key = settings.openalex_api_key
        return httpx.AsyncClient(timeout=self.timeout,
                                 headers={"Authorization": f"Bearer {key.get_secret_value()}"} if key else None)

    async def search(self, query: str, per_page: int = 0, page: int = 1, *,
                     from_publication_date: date | None = None, newest: bool = False,
                     most_cited: bool = False, min_citations: int | None = None) -> list[PaperMetadata]:
        filters = []
        if cites := _CITATIONS.search(query):
            filters.append(f"cites:{cites[1].upper()}")
            query = query[:cites.start()].strip()
        params: dict[str, object] = {
            "search": query,
            "per-page": per_page or self.per_page,
            "page": page or 1,
        }
        if from_publication_date is not None or newest:
            filters.append(f"to_publication_date:{date.today().isoformat()}")
        if from_publication_date is not None:
            filters.append(f"from_publication_date:{from_publication_date.isoformat()}")
        if min_citations:
            filters.append(f"cited_by_count:>{min_citations - 1}")
        if filters:
            params["filter"] = ",".join(filters)
        if most_cited:
            params["sort"] = "cited_by_count:desc"
        elif newest:
            params["sort"] = "publication_date:desc"
        async with self._client() as client:
            r = await client.get(f"{self.base_url}/works", params=params)
            r.raise_for_status()
            data = r.json()
        return [self._to_metadata(w) for w in data.get("results", []) or []]

    async def get(self, external_id: str) -> PaperMetadata | None:
        async with self._client() as client:
            r = await client.get(f"{self.base_url}/works/{quote(external_id, safe='')}")
            if r.status_code == 404:
                return None
            r.raise_for_status()
            work = r.json()
        return self._to_metadata(work) if work else None

    async def related(self, external_id: str, relation: str, limit: int) -> list[PaperMetadata]:
        paper = await self.get(external_id)
        if paper is None:
            return []
        if relation == "citations":
            params = {"filter": f"cites:{paper.external_id}", "per-page": limit}
        else:
            refs = json.loads(paper.metadata_json).get("referenced_works", [])[:limit]
            if not refs:
                return []
            ids = [source_identifier("openalex", ref.rsplit("/", 1)[-1]) for ref in refs]
            params = {"filter": "openalex_id:" + "|".join(ids), "per-page": limit}
        async with self._client() as client:
            r = await client.get(f"{self.base_url}/works", params=params)
            r.raise_for_status()
        return [self._to_metadata(w) for w in r.json().get("results", [])[:limit]]

    def _to_metadata(self, w: dict) -> PaperMetadata:
        openalex_id = w.get("id")
        external_id = openalex_id.rsplit("/", 1)[-1] if openalex_id else None

        authors: list[str] = []
        for authorship in w.get("authorships") or []:
            name = (authorship.get("author") or {}).get("display_name")
            if name:
                authors.append(name)

        primary = w.get("primary_location") or {}
        venue = (primary.get("source") or {}).get("display_name")
        if not venue:
            venue = (w.get("host_venue") or {}).get("display_name")

        doi = w.get("doi")
        if doi and doi.startswith("https://doi.org/"):
            doi = doi[len("https://doi.org/"):]

        source_url = primary.get("landing_page_url") or openalex_id

        return PaperMetadata(
            source_provider="openalex",
            external_id=external_id,
            title=w.get("title"),
            authors=authors,
            publication_year=w.get("publication_year"),
            venue=venue,
            doi=doi,
            source_url=source_url,
            abstract_text=reconstruct_abstract(w.get("abstract_inverted_index")),
            citation_count=w.get("cited_by_count"),
            metadata_json=json.dumps(w),
        )


def reconstruct_abstract(inverted: dict | None) -> str | None:
    """Rebuild plain text from an OpenAlex abstract_inverted_index."""
    if not inverted:
        return None
    max_pos = 0
    for positions in inverted.values():
        for p in positions or []:
            if p > max_pos:
                max_pos = p
    words: list[str | None] = [None] * (max_pos + 1)
    for word, positions in inverted.items():
        for p in positions or []:
            if 0 <= p <= max_pos:
                words[p] = word
    text = " ".join(w for w in words if w)
    return text or None
