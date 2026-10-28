"""SEApp AI service (FastAPI).

Owns scholarly source integration (OpenAlex / Semantic Scholar) and the
LLM-backed paper analysis. The Java backend calls these endpoints and remains
responsible for persistence, auth and orchestration.
"""
import logging
import os

import httpx
from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel

from .models import PaperMetadata
from .openalex import OpenAlexClient
from .semanticscholar import SemanticScholarClient

logger = logging.getLogger(__name__)

OPENALEX_BASE_URL = os.getenv("OPENALEX_BASE_URL", "https://api.openalex.org")
OPENALEX_MAILTO = os.getenv("OPENALEX_MAILTO", "")

app = FastAPI(
    title="SEApp AI service",
    description="Scholarly search, paper analysis and project clarification.",
)

_openalex = OpenAlexClient()
_semantic_scholar = SemanticScholarClient()


def _pick_client(provider: str):
    p = (provider or "openalex").strip().lower()
    if p in ("semanticscholar", "semantic-scholar", "s2"):
        return _semantic_scholar
    return _openalex


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/api/v1/papers/search", response_model=list[PaperMetadata])
async def papers_search(
    q: str = Query(min_length=1),
    provider: str = Query("openalex"),
    per_page: int = Query(100, ge=1, le=200),
    page: int = Query(1, ge=1),
):
    """Search papers and return normalized metadata."""
    client = _pick_client(provider)
    try:
        return await client.search(q, per_page, page)
    except HTTPException:
        raise
    except Exception as exc:  # upstream/network failure
        raise HTTPException(status_code=502, detail=f"scholarly search failed: {exc}")


@app.get("/api/v1/papers/{provider}/{external_id}", response_model=PaperMetadata)
async def paper_detail(provider: str, external_id: str):
    """Fetch a single normalized paper by provider + external id."""
    client = _pick_client(provider)
    try:
        result = await client.get(external_id)
    except HTTPException:
        raise
    except Exception as exc:  # upstream/network failure
        raise HTTPException(status_code=502, detail=f"scholarly fetch failed: {exc}")
    if result is None:
        raise HTTPException(status_code=404, detail="paper not found")
    return result


class SearchResult(BaseModel):
    id: str
    title: str
    year: int | None = None
    doi: str | None = None


@app.get("/api/v1/search", response_model=list[SearchResult])
async def search(q: str = Query(min_length=1), per_page: int = 10):
    """Thin OpenAlex proxy kept for the simple search clients."""
    params = {"search": q, "per-page": per_page}
    if OPENALEX_MAILTO:
        params["mailto"] = OPENALEX_MAILTO
    async with httpx.AsyncClient(timeout=20) as client:
        r = await client.get(f"{OPENALEX_BASE_URL}/works", params=params)
        r.raise_for_status()
        data = r.json()
    out = []
    for w in data.get("results", []):
        out.append(
            SearchResult(
                id=w.get("id", ""),
                title=w.get("title", ""),
                year=w.get("publication_year"),
                doi=w.get("doi"),
            )
        )
    return out


# The analysis router needs the optional `anthropic` dependency. Without it the
# service still serves the scholarly endpoints, only /api/v1/papers/analyze is absent.
try:
    from .analysis import router as analysis_router

    app.include_router(analysis_router)
except ImportError as exc:  # pragma: no cover - optional dependency
    logger.warning("Paper analysis disabled: %s", exc)


# Clarification (M2) lives in the same process. Its optional dependencies
# (langgraph, langchain-google-genai, filelock) are installed with the service;
# without them the scholarly and analysis endpoints keep working.
try:
    from .clarification.api import mount as mount_clarification

    mount_clarification(app)
except ImportError as exc:  # pragma: no cover - optional dependency
    logger.warning("Clarification disabled: %s", exc)
