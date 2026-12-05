"""HTTP contract of the paper analysis endpoint."""
import asyncio
import secrets

from fastapi import APIRouter, Header, HTTPException, Request
from pdf_reader import open_pdf

from ..analysis.comparison import compare_cached_papers
from ..analysis.schemas import AnalyzeRequest, AnalyzeResponse, CompareRequest
from ..analysis.workflow import analyze_paper
from ..core.config import settings

router = APIRouter(prefix="/api/v1/papers", tags=["papers"])


@router.post("/analyze", response_model=AnalyzeResponse)
async def analyze(req: AnalyzeRequest) -> AnalyzeResponse:
    return await analyze_paper(req)


@router.post("/pdf-metadata")
async def pdf_metadata(request: Request):
    pdf = bytearray()
    async for chunk in request.stream():
        if len(pdf) + len(chunk) > 20 * 1024 * 1024:
            raise HTTPException(413, "PDF exceeds 20 MiB")
        pdf.extend(chunk)
    try:
        with open_pdf(bytes(pdf)) as document:
            metadata = document.metadata or {}
    except (RuntimeError, ValueError):
        return {}
    return {"title": metadata.get("title"), "author": metadata.get("author")}


@router.post("/compare/code-mode")
async def compare_code_mode(body: CompareRequest, request: Request, x_service_key: str = Header(default="")):
    if not settings.m4_code_mode_enabled:
        raise HTTPException(404, "Code Mode is disabled")
    secret = settings.clarification_service_key
    if not secret or not secret.get_secret_value():
        raise HTTPException(503, "Internal service key is not configured")
    if not x_service_key or not secrets.compare_digest(x_service_key.encode(), secret.get_secret_value().encode()):
        raise HTTPException(401, "Invalid internal service key")
    try:
        # Reserve time for the standard report fallback within the chat client's 90s budget.
        async with asyncio.timeout(25):
            async with request.app.state.m4_code_mode_slots:
                return await compare_cached_papers(body)
    except TimeoutError as error:
        raise HTTPException(504, "Code Mode report deadline exceeded") from error
