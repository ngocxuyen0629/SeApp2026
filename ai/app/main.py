"""SEApp AI service (FastAPI)."""
import os

import httpx
from fastapi import FastAPI, Query
from pydantic import BaseModel

OPENALEX_BASE_URL = os.getenv("OPENALEX_BASE_URL", "https://api.openalex.org")
OPENALEX_MAILTO = os.getenv("OPENALEX_MAILTO", "")

app = FastAPI(title="SEApp AI service")


@app.get("/health")
def health():
    return {"status": "ok"}


class SearchResult(BaseModel):
    id: str
    title: str
    year: int | None = None
    doi: str | None = None


@app.get("/api/v1/search", response_model=list[SearchResult])
async def search(q: str = Query(min_length=1), per_page: int = 10):
    """Search papers via OpenAlex. Backend Java sẽ proxy tới endpoint này."""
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
