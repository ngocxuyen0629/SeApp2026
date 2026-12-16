"""Internal, single-worker gateway for shared paper discovery and retrieval."""

import asyncio
from contextlib import asynccontextmanager
from hmac import compare_digest
from typing import Annotated
from urllib.parse import quote, unquote

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response
from processed_pdf.ar5iv import Ar5ivFetcher, is_unversioned_id
from processed_pdf.open_access import fetch_arxiv_pdf

from ..core.config import settings
from ..core.paper_identity import arxiv_id, source_identifier
from .openalex_client import OpenAlexClient
from .semantic_scholar_client import SemanticScholarBusy, SemanticScholarClient

_PAPER_PATH = "/graph/v1/paper/"
_SEARCH_PATHS = {_PAPER_PATH + suffix for suffix in ("search", "search/bulk", "search/match")}
_READ_POST_FIELDS = {
    _PAPER_PATH + "batch": {"ids"},
    "/recommendations/v1/papers/": {"positivePaperIds", "negativePaperIds"},
}


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.scholar_queue = asyncio.Lock()
    app.state.openalex_queue = asyncio.Semaphore(settings.openalex_gateway_concurrency)
    app.state.arxiv_queue = asyncio.Lock()
    app.state.ar5iv = Ar5ivFetcher()
    async with httpx.AsyncClient(timeout=30) as client:
        app.state.scholar_http = client
        yield


def require_service_key(x_service_key: Annotated[str, Header()] = ""):
    key = settings.clarification_service_key
    if not key or not key.get_secret_value():
        raise HTTPException(503, "Scholar gateway service key is not configured")
    if not compare_digest(key.get_secret_value().encode(), x_service_key.encode()):
        raise HTTPException(401, "Invalid service key")


app = FastAPI(lifespan=lifespan, openapi_url=None)
_scholar = SemanticScholarClient()
_openalex = OpenAlexClient()


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/semantic-scholar", dependencies=[Depends(require_service_key)])
@app.post("/semantic-scholar", dependencies=[Depends(require_service_key)])
async def semantic_scholar(
    request: Request,
    path: Annotated[str, Query(max_length=1024)],
    x_request_timeout: Annotated[float, Header(gt=0, le=30)] = 30,
    body: dict[str, list[str]] | None = None,
):
    if request.method == "POST":
        if (path not in _READ_POST_FIELDS or body is None or body.keys() != _READ_POST_FIELDS[path]
                or sum(map(len, body.values())) > 500
                or any(len(identifier) > 260 for ids in body.values() for identifier in ids)):
            raise HTTPException(400, "Unsupported paper lookup")
    elif path not in _SEARCH_PATHS:
        if not path.startswith(_PAPER_PATH):
            raise HTTPException(400, "Unsupported paper path")
        paper_id = path.removeprefix(_PAPER_PATH)
        relation = ""
        if paper_id.endswith(("/citations", "/references")):
            paper_id, relation = paper_id.rsplit("/", 1)
            relation = "/" + relation
        paper_id = unquote(paper_id)
        if paper_id.startswith("ARXIV:") and arxiv_id(paper_id.removeprefix("ARXIV:")):
            identifier = paper_id
        else:
            try:
                identifier = source_identifier("semanticscholar", paper_id)
            except ValueError as exc:
                raise HTTPException(400, "Unsupported paper identifier") from exc
        path = _PAPER_PATH + quote(identifier, safe="") + relation

    params = [(name, value) for name, value in request.query_params.multi_items() if name != "path"]
    try:
        # One waiter at a time owns lookup and retries so a 429 updates the cooldown before the next lookup.
        async with asyncio.timeout(x_request_timeout), request.app.state.scholar_queue:
            upstream = await _scholar.request_upstream(
                request.app.state.scholar_http, path, params=params, method=request.method,
                body=body if request.method == "POST" else None,
            )
    except SemanticScholarBusy as exc:
        raise HTTPException(429, str(exc)) from exc
    except (TimeoutError, httpx.TimeoutException) as exc:
        raise HTTPException(504, "Semantic Scholar lookup timed out") from exc
    except httpx.TransportError as exc:
        raise HTTPException(502, "Semantic Scholar is unavailable") from exc
    return Response(upstream.content, status_code=upstream.status_code, media_type="application/json")


@app.get("/openalex/works", dependencies=[Depends(require_service_key)])
async def openalex(request: Request, x_request_timeout: Annotated[float, Header(gt=0, le=30)] = 30):
    try:
        async with asyncio.timeout(x_request_timeout), request.app.state.openalex_queue:
            upstream = await _openalex.search_upstream(request.query_params.multi_items())
    except (TimeoutError, httpx.TimeoutException) as exc:
        raise HTTPException(504, "OpenAlex lookup timed out") from exc
    except httpx.TransportError as exc:
        raise HTTPException(502, "OpenAlex is unavailable") from exc
    return Response(upstream.content, status_code=upstream.status_code, media_type="application/json")


@app.get("/arxiv/pdf", dependencies=[Depends(require_service_key)])
async def arxiv_pdf(request: Request, identifier: Annotated[str, Query(max_length=100)]):
    if arxiv_id(identifier) != identifier:
        raise HTTPException(400, "Invalid arXiv identifier")
    try:
        async with asyncio.timeout(30), request.app.state.arxiv_queue:
            document = await fetch_arxiv_pdf(identifier, wait=True)
    except TimeoutError as exc:
        raise HTTPException(504, "arXiv download exceeded its time budget") from exc
    if document is None:
        raise HTTPException(502, "arXiv PDF is unavailable")
    return Response(document[1], media_type="application/pdf")


@app.get("/ar5iv/html", dependencies=[Depends(require_service_key)])
async def ar5iv_html(request: Request, identifier: Annotated[str, Query(max_length=100)]):
    if not is_unversioned_id(identifier):
        raise HTTPException(400, "Invalid unversioned arXiv identifier")
    body = await request.app.state.ar5iv.fetch(request.app.state.scholar_http, identifier)
    if body is None:
        raise HTTPException(502, "ar5iv HTML is unavailable")
    return Response(body, media_type="text/html")
