"""HTTP endpoints for scholarly-paper discovery."""
import asyncio
import os
import logging
from datetime import date
from hmac import compare_digest

import httpx
from fastapi import APIRouter, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field

from ..core.config import settings
from ..papers.openalex_client import OpenAlexClient
from ..papers.query_attempts import AttemptLog, attempt_log
from ..papers.schemas import PaperMetadata, ProfileBenchmarkRequest, ProfileBenchmarkSuggestion, ProfileSearchRequest, SearchExecution
from ..papers.semantic_scholar_client import SemanticScholarBusy, SemanticScholarClient
from ..papers.services import UpstreamFailure
from ..papers.workflow import benchmarks_configured, search_profile, suggest_benchmarks
from .workflow_stream import workflow_stream

router = APIRouter(tags=["papers"])
log = logging.getLogger(__name__)

OPENALEX_BASE_URL = os.getenv("OPENALEX_BASE_URL", "https://api.openalex.org")

_openalex = OpenAlexClient()
_citation_openalex = OpenAlexClient(timeout=10)
_semantic_scholar = SemanticScholarClient()


def pick_client(provider: str):
    p = (provider or "openalex").strip().lower()
    if p in ("semanticscholar", "semantic-scholar", "s2"):
        return _semantic_scholar
    return _openalex


@router.get("/api/v1/papers/search", response_model=list[PaperMetadata] | SearchExecution)
async def papers_search(
    q: str = Query(min_length=1),
    provider: str = Query("openalex"),
    per_page: int = Query(100, ge=1, le=200),
    page: int = Query(1, ge=1),
    from_publication_date: date | None = None,
    newest: bool = False,
    most_cited: bool = False,
    min_citations: int | None = Query(None, ge=0),
    include_attempts: bool = False,
):
    """Search papers and return normalized metadata."""
    log_capture = AttemptLog() if include_attempts else None
    token = attempt_log.set(log_capture)
    try:
        client = pick_client(provider)
        if from_publication_date is not None or newest or most_cited or min_citations is not None:
            if from_publication_date is not None and from_publication_date > date.today():
                raise HTTPException(422, "Ngày bắt đầu không được nằm trong tương lai.")
            papers = await client.search(q, per_page, page, from_publication_date=from_publication_date,
                                         newest=newest, most_cited=most_cited, min_citations=min_citations)
        else:
            papers = await client.search(q, per_page, page)
        return SearchExecution(papers=papers, attempts=log_capture.attempts) if log_capture else papers
    except httpx.HTTPError as exc:
        if log_capture and log_capture.attempts:
            return SearchExecution(papers=[], attempts=log_capture.attempts, failed=True)
        if not isinstance(exc, SemanticScholarBusy):
            raise HTTPException(status_code=502, detail="Scholarly search unavailable") from exc
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except HTTPException:
        raise
    except Exception as exc:  # upstream/network failure
        raise HTTPException(status_code=502, detail=f"scholarly search failed: {exc}") from exc
    finally:
        attempt_log.reset(token)


@router.post("/api/v1/papers/profile-search", response_model=list[PaperMetadata] | SearchExecution)
async def papers_profile_search(request: ProfileSearchRequest,
                                x_service_key: str = Header(default=''), include_attempts: bool = False):
    _require_service_key(x_service_key)
    try:
        return await search_profile(request, include_attempts=True) if include_attempts else await search_profile(request)
    except SemanticScholarBusy as exc:
        raise HTTPException(503, 'Semantic Scholar is rate limited') from exc
    except httpx.HTTPError as exc:
        log.warning('Semantic Scholar profile search failed: %s', type(exc).__name__)
        raise HTTPException(502, 'Semantic Scholar search unavailable') from exc


@router.post("/api/v1/papers/profile-search/stream")
async def papers_profile_search_stream(request: ProfileSearchRequest, http_request: Request,
                                       x_service_key: str = Header(default=''), include_attempts: bool = False):
    _require_service_key(x_service_key)
    return workflow_stream(lambda _: papers_profile_search(request, x_service_key, include_attempts), http_request)


def _require_service_key(x_service_key: str):
    expected = settings.clarification_service_key
    if not expected or not expected.get_secret_value():
        raise HTTPException(503, 'Scholarly service key is not configured')
    if not compare_digest(x_service_key.encode(), expected.get_secret_value().encode()):
        raise HTTPException(401, 'Invalid service key')


@router.post('/api/v1/papers/profile-benchmark-suggestions',
             response_model=list[ProfileBenchmarkSuggestion])
async def papers_profile_benchmark_suggestions(
    request: ProfileBenchmarkRequest,
    x_service_key: str = Header(default=''),
):
    _require_service_key(x_service_key)
    if (profile := request.confirmed_profile()) is None:
        raise HTTPException(422, 'A confirmed research task is required')
    if not benchmarks_configured():
        raise HTTPException(503, 'Profile benchmark suggestions are not configured')
    try:
        return await suggest_benchmarks(profile, request.search_query)
    except TimeoutError as exc:
        raise HTTPException(504, 'Profile benchmark suggestion timed out') from exc
    except UpstreamFailure as exc:
        log.warning('Profile benchmark suggestions failed: %s', exc)
        raise HTTPException(502, str(exc)) from exc


@router.post('/api/v1/papers/profile-benchmark-suggestions/stream')
async def papers_profile_benchmark_suggestions_stream(
    request: ProfileBenchmarkRequest, http_request: Request, x_service_key: str = Header(default=''),
):
    _require_service_key(x_service_key)
    return workflow_stream(lambda _: papers_profile_benchmark_suggestions(request, x_service_key), http_request)


class CitationGraphSeed(BaseModel):
    openalexId: str | None = Field(None, pattern=r"^W[0-9]{1,22}$")
    doi: str | None = Field(None, max_length=255)
    sourceUrl: str | None = Field(None, max_length=2048)
    publicationPeriod: str | None = Field(None, pattern=r"^[0-9]{4}(?:-(?:0[1-9]|1[0-2]))?$")
    loadPeriod: bool = False
    similarity: bool = False


@router.post("/api/v1/papers/citation-graph")
async def paper_citation_graph(seed: CitationGraphSeed, x_service_key: str = Header(default="")):
    _require_service_key(x_service_key)
    try:
        if seed.similarity:
            async with asyncio.timeout(20):
                return await _citation_openalex.similarity_neighborhood(seed.openalexId, seed.doi, seed.sourceUrl)
        return await _citation_openalex.citation_neighborhood(
            seed.openalexId, seed.doi, seed.sourceUrl, seed.publicationPeriod, seed.loadPeriod
        )
    except (LookupError, ValueError) as exc:
        raise HTTPException(404, "Paper could not be identified in OpenAlex") from exc
    except (httpx.HTTPError, TimeoutError) as exc:
        log.warning("OpenAlex citation graph failed: %s", type(exc).__name__)
        raise HTTPException(502, "OpenAlex citation data unavailable") from exc


@router.get("/api/v1/papers/{provider}/{external_id}", response_model=PaperMetadata)
async def paper_detail(provider: str, external_id: str):
    """Fetch a single normalized paper by provider + external id."""
    try:
        result = await pick_client(provider).get(external_id)
    except SemanticScholarBusy as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except HTTPException:
        raise
    except Exception as exc:  # upstream/network failure
        raise HTTPException(status_code=502, detail=f"scholarly fetch failed: {exc}") from exc
    if result is None:
        raise HTTPException(status_code=404, detail="paper not found")
    return result


class SearchResult(BaseModel):
    id: str
    title: str
    year: int | None = None
    doi: str | None = None


@router.get("/api/v1/search", response_model=list[SearchResult])
async def search(q: str = Query(min_length=1), per_page: int = 10):
    """Thin OpenAlex proxy kept for the simple search clients."""
    params = {"search": q, "per-page": per_page}
    async with httpx.AsyncClient(timeout=20) as client:
        response = await client.get(f"{OPENALEX_BASE_URL}/works", params=params)
        response.raise_for_status()
        data = response.json()
    return [
        SearchResult(
            id=work.get("id", ""),
            title=work.get("title", ""),
            year=work.get("publication_year"),
            doi=work.get("doi"),
        )
        for work in data.get("results", [])
    ]
