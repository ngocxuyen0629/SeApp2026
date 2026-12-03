"""HTTP endpoints for scholarly-paper discovery."""
import os
import json
from datetime import date
from hmac import compare_digest

import httpx
from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from ..papers.models import PaperMetadata
from ..papers.benchmark_search import BenchmarkSearchRequest, BenchmarkSearchResult, benchmark_search, stream_benchmark_search
from ..papers.benchmark_suggestions import BenchmarkSuggestion, suggest_benchmarks
from ..papers.benchmark_upload import BenchmarkUploadAnalysis, MAX_UPLOAD_BYTES, analyze_benchmark_upload
from ..core.config import settings
from ..papers.openalex import OpenAlexClient
from ..papers import profile_benchmark_suggestions
from ..papers.semanticscholar import SemanticScholarBusy, SemanticScholarClient

router = APIRouter(tags=["papers"])

OPENALEX_BASE_URL = os.getenv("OPENALEX_BASE_URL", "https://api.openalex.org")

_openalex = OpenAlexClient()
_semantic_scholar = SemanticScholarClient()


def pick_client(provider: str):
    p = (provider or "openalex").strip().lower()
    if p in ("semanticscholar", "semantic-scholar", "s2"):
        return _semantic_scholar
    return _openalex


@router.get("/api/v1/papers/search", response_model=list[PaperMetadata])
async def papers_search(
    q: str = Query(min_length=1),
    provider: str = Query("openalex"),
    per_page: int = Query(100, ge=1, le=200),
    page: int = Query(1, ge=1),
    from_publication_date: date | None = None,
    newest: bool = False,
    most_cited: bool = False,
    min_citations: int | None = Query(None, ge=0),
):
    """Search papers and return normalized metadata."""
    try:
        client = pick_client(provider)
        if from_publication_date is not None or newest or most_cited or min_citations is not None:
            if from_publication_date is not None and from_publication_date > date.today():
                raise HTTPException(422, "Ngày bắt đầu không được nằm trong tương lai.")
            return await client.search(q, per_page, page, from_publication_date=from_publication_date,
                                       newest=newest, most_cited=most_cited, min_citations=min_citations)
        return await client.search(q, per_page, page)
    except SemanticScholarBusy as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except HTTPException:
        raise
    except Exception as exc:  # upstream/network failure
        raise HTTPException(status_code=502, detail=f"scholarly search failed: {exc}") from exc


@router.post("/api/v1/papers/benchmark-search", response_model=BenchmarkSearchResult)
async def papers_benchmark_search(request: BenchmarkSearchRequest, x_service_key: str = Header(default='')):
    _require_benchmark_key(x_service_key)
    return await benchmark_search(request)


@router.post("/api/v1/papers/benchmark-search/stream", include_in_schema=False)
async def papers_benchmark_stream(request: BenchmarkSearchRequest, x_service_key: str = Header(default='')):
    _require_benchmark_key(x_service_key)

    async def snapshots():
        async for status, result in stream_benchmark_search(request):
            yield json.dumps({'status': status, 'result': result.model_dump(mode='json', by_alias=True) if result else None}) + '\n'

    return StreamingResponse(snapshots(), media_type='application/x-ndjson')


def _require_benchmark_key(x_service_key: str):
    expected = settings.clarification_service_key
    if not expected or not expected.get_secret_value():
        raise HTTPException(503, 'Benchmark search is not configured')
    if not compare_digest(x_service_key.encode(), expected.get_secret_value().encode()):
        raise HTTPException(401, 'Invalid service key')


@router.post("/api/v1/papers/benchmark-upload", response_model=BenchmarkUploadAnalysis)
async def papers_benchmark_upload(
    request: Request,
    benchmark: str = Query(min_length=2, max_length=100),
    x_service_key: str = Header(default=''),
):
    _require_benchmark_key(x_service_key)
    if len(benchmark.strip()) < 2:
        raise HTTPException(422, 'Benchmark is required')
    return await analyze_benchmark_upload(await _read_uploaded_pdf(request), benchmark)


@router.post("/api/v1/papers/benchmark-suggestions", response_model=list[BenchmarkSuggestion])
async def papers_benchmark_suggestions(request: Request, x_service_key: str = Header(default='')):
    _require_benchmark_key(x_service_key)
    pdf = await _read_uploaded_pdf(request)
    try:
        return await suggest_benchmarks(pdf)
    except TimeoutError as exc:
        raise HTTPException(504, 'PDF benchmark suggestion timed out') from exc
    except OverflowError as exc:
        raise HTTPException(413, 'PDF exceeds the page limit') from exc
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(422, 'PDF is encrypted or cannot be read') from exc


@router.post('/api/v1/papers/profile-benchmark-suggestions',
             response_model=list[profile_benchmark_suggestions.ProfileBenchmarkSuggestion])
async def papers_profile_benchmark_suggestions(
    request: profile_benchmark_suggestions.ProfileBenchmarkRequest,
    x_service_key: str = Header(default=''),
):
    _require_benchmark_key(x_service_key)
    if (profile := request.confirmed_profile()) is None:
        raise HTTPException(422, 'A confirmed research task is required')
    if not profile_benchmark_suggestions.configured():
        raise HTTPException(503, 'Profile benchmark suggestions are not configured')
    try:
        return await profile_benchmark_suggestions.suggest(profile)
    except TimeoutError as exc:
        raise HTTPException(504, 'Profile benchmark suggestion timed out') from exc
    except profile_benchmark_suggestions.UpstreamFailure as exc:
        raise HTTPException(502, str(exc)) from exc


async def _read_uploaded_pdf(request: Request) -> bytes:
    if request.headers.get('content-type', '').split(';', 1)[0].strip().lower() != 'application/pdf':
        raise HTTPException(415, 'Expected application/pdf')
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, 'PDF exceeds the size limit')
        body.extend(chunk)
    if not body.startswith(b'%PDF-'):
        raise HTTPException(422, 'Invalid PDF signature')
    return bytes(body)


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
