"""HTTP endpoints for scholarly-paper discovery."""
import os
import time

import httpx
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from ..core.logging import get_logger
from ..papers.models import PaperMetadata
from ..papers.openalex import OpenAlexClient
from ..papers.semanticscholar import SemanticScholarClient

router = APIRouter(tags=["papers"])
log = get_logger("seapp.paper-search")

OPENALEX_BASE_URL = os.getenv("OPENALEX_BASE_URL", "https://api.openalex.org")
OPENALEX_MAILTO = os.getenv("OPENALEX_MAILTO", "")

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
):
    """Search papers and return normalized metadata."""
    started = time.perf_counter()
    log.info("[paper-search] start provider=%s page=%s per_page=%s query=%r", provider, page, per_page, q[:120])
    try:
        results = await pick_client(provider).search(q, per_page, page)
    except HTTPException:
        raise
    except Exception as exc:  # upstream/network failure
        log.error("[paper-search] failed provider=%s error=%s elapsed_ms=%d detail=%s", provider,
                  type(exc).__name__, (time.perf_counter() - started) * 1000, str(exc)[:200])
        raise HTTPException(status_code=502, detail=f"scholarly search failed: {exc}") from exc
    log.info("[paper-search] done provider=%s results=%d elapsed_ms=%d", provider, len(results),
             (time.perf_counter() - started) * 1000)
    return results


@router.get("/api/v1/papers/{provider}/{external_id}", response_model=PaperMetadata)
async def paper_detail(provider: str, external_id: str):
    """Fetch a single normalized paper by provider + external id."""
    try:
        result = await pick_client(provider).get(external_id)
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
    if OPENALEX_MAILTO:
        params["mailto"] = OPENALEX_MAILTO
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
