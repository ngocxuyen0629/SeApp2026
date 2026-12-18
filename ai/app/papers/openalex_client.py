"""OpenAlex adapter: fetch + normalize works into PaperMetadata."""
import asyncio
import json
import os
import re
from datetime import date
from urllib.parse import quote

import httpx

from ..core.config import settings
from .query_attempts import finish_attempt, start_attempt
from .schemas import PaperMetadata
from .similarity_graph import build_similarity_graph, citing_index
from ..core.paper_identity import arxiv_id, normalize_doi, source_identifier

DEFAULT_BASE_URL = "https://api.openalex.org"
_CITATIONS = re.compile(r"(?:^|\s)cites:(W[0-9]+)\s*$", re.I)
_WORK_ID = re.compile(r"W[0-9]{1,22}")
_GRAPH_FIELDS = "id,display_name,publication_year,publication_date,publication_date_precision,cited_by_count"
_GRAPH_NEIGHBOR_LIMIT = 10
_SIMILARITY_FIELDS = f"{_GRAPH_FIELDS},referenced_works"


def _publication_period(work: dict) -> str | None:
    if work.get("publication_date_precision") in ("day", "month"):
        value = work.get("publication_date") or ""
        if re.match(r"^[0-9]{4}-(0[1-9]|1[0-2])(?:-|$)", value):
            return value[:7]
    year = work.get("publication_year")
    return str(year) if year else None


def _work_id(value: str) -> str:
    short_id = value.rsplit("/", 1)[-1]
    return short_id if _WORK_ID.fullmatch(short_id) else ""


def _graph_paper(paper_id, work):
    return {"id": paper_id, "title": work.get("display_name") or paper_id,
            "year": work.get("publication_year"), "citationCount": work.get("cited_by_count"),
            "publicationPeriod": _publication_period(work)}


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
        attempt = start_attempt("openalex", query, **{key: params[key] for key in ("filter", "sort") if key in params})
        if gateway := settings.scholar_gateway_url.rstrip("/"):
            key = settings.clarification_service_key
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                r = await client.get(f"{gateway}/openalex/works", params=params,
                                     headers={"X-Service-Key": key.get_secret_value() if key else "",
                                              "X-Request-Timeout": str(self.timeout)})
        else:
            r = await self.search_upstream(params)
        r.raise_for_status()
        data = r.json()
        papers = [self._to_metadata(w) for w in data.get("results", []) or []]
        return finish_attempt(attempt, papers)

    async def search_upstream(self, params):
        async with self._client() as client:
            return await client.get(f"{self.base_url}/works", params=params)

    async def get(self, external_id: str) -> PaperMetadata | None:
        async with self._client() as client:
            r = await client.get(f"{self.base_url}/works/{quote(external_id, safe='')}")
            if r.status_code == 404:
                return None
            r.raise_for_status()
            work = r.json()
        return self._to_metadata(work) if work else None

    async def _graph_seed(self, client, openalex_id, doi, source_url, fields):
        lookup = openalex_id
        if not _WORK_ID.fullmatch(openalex_id or ""):
            preprint = arxiv_id(source_url)
            identifier = normalize_doi(doi) or (f"10.48550/arxiv.{preprint}" if preprint else "")
            if not identifier:
                raise LookupError("No OpenAlex ID, DOI or arXiv ID")
            lookup = source_identifier("openalex", identifier)
        response = await client.get(f"{self.base_url}/works/{quote(lookup, safe='')}", params={"select": fields})
        if response.status_code == 404:
            raise LookupError("Paper is not indexed by OpenAlex")
        response.raise_for_status()
        work = response.json()
        paper_id = _work_id(work.get("id") or "")
        if not paper_id:
            raise LookupError("Paper is not indexed by OpenAlex")
        return paper_id, work

    async def citation_neighborhood(self, openalex_id: str | None, doi: str | None, source_url: str | None,
                                     publication_period: str | None = None, load_period: bool = False) -> dict:
        async with self._client() as client:
            known_id = bool(_WORK_ID.fullmatch(openalex_id or ""))
            if not known_id or (load_period and publication_period is None):
                openalex_id, work = await self._graph_seed(
                    client, openalex_id, doi, source_url, "id,publication_year,publication_date,publication_date_precision")
                publication_period = _publication_period(work)

            async def neighbors(relation: str) -> list[dict]:
                response = await client.get(f"{self.base_url}/works", params={
                    "filter": f"{relation}:{openalex_id}", "sort": "cited_by_count:desc",
                    "per_page": _GRAPH_NEIGHBOR_LIMIT, "select": _GRAPH_FIELDS,
                })
                response.raise_for_status()
                papers = []
                for work in response.json()["results"][:_GRAPH_NEIGHBOR_LIMIT]:
                    paper_id = _work_id(work.get("id") or "")
                    if paper_id and paper_id != openalex_id:
                        papers.append(_graph_paper(paper_id, work))
                return papers

            # Wait for both reads before closing their shared client, even when one fails.
            citations, references = await asyncio.gather(neighbors("cites"), neighbors("cited_by"),
                                                         return_exceptions=True)
            for result in (citations, references):
                if isinstance(result, BaseException):
                    raise result
            return {"paperId": openalex_id, "publicationPeriod": publication_period,
                    "citations": citations, "references": references}

    async def similarity_neighborhood(self, openalex_id: str | None, doi: str | None, source_url: str | None) -> dict:
        async with self._client() as client:
            seed_id, seed = await self._graph_seed(client, openalex_id, doi, source_url, _SIMILARITY_FIELDS)

            async def list_works(filter_value, limit, **params):
                response = await client.get(f"{self.base_url}/works", params={
                    "filter": filter_value, "per_page": limit, "select": _SIMILARITY_FIELDS, **params,
                })
                response.raise_for_status()
                return {paper_id: work for work in response.json()["results"][:limit]
                        if (paper_id := _work_id(work.get("id") or ""))}

            def reference_ids(work):
                return list(dict.fromkeys(short_id for value in work.get("referenced_works") or []
                                          if (short_id := _work_id(value))))

            async def batch(ids):
                return await list_works(f"openalex_id:{'|'.join(ids)}", len(ids))

            seed_refs = reference_ids(seed)
            refs = seed_refs[:100]
            reads = await asyncio.gather(
                list_works(f"cites:{seed_id}", 100, sort="cited_by_count:desc"),
                *(batch(refs[i:i + 50]) for i in range(0, len(refs), 50)),
                return_exceptions=True,
            )
            for result in reads:
                if isinstance(result, BaseException):
                    raise result
            citations, *reference_pages = reads
            works = {seed_id: seed}
            for page in [citations, *reference_pages]:
                works.update(page)
            references = {paper_id: set(reference_ids(work)) for paper_id, work in works.items()}
            witnesses = tuple(works)
            incoming = citing_index({paper_id: references[paper_id] for paper_id in citations})
            excluded = set(works) | set(seed_refs)
            extra_ids = sorted(incoming.keys() - excluded, key=lambda paper_id: (-len(incoming[paper_id]), paper_id))[:30]
            for paper_id, work in (await batch(extra_ids) if extra_ids else {}).items():
                targets = set(reference_ids(work))
                if paper_id not in works and seed_id not in targets:
                    works[paper_id] = work
                    references[paper_id] = targets

        papers = {paper_id: {
            **_graph_paper(paper_id, work),
            "publicationDate": work.get("publication_date") if work.get("publication_date_precision") == "day" else None,
        } for paper_id, work in works.items()}
        graph = build_similarity_graph(seed_id, papers, references, witnesses)
        return {"paperId": seed_id, "publicationPeriod": _publication_period(seed), "citations": [], "references": [],
                "similarity": graph}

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
