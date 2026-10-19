"""SEApp AI service (FastAPI).

Owns scholarly source integration (OpenAlex / Semantic Scholar) and, in
later modules, LLM-based processing. The Java backend calls these endpoints
and remains responsible for persistence, auth and orchestration.
"""
from fastapi import FastAPI, HTTPException, Query

from .models import PaperMetadata
from .openalex import OpenAlexClient
from .semanticscholar import SemanticScholarClient

app = FastAPI(title="SEApp AI service")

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
