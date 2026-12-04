"""HTTP contract of the paper analysis endpoint."""
from fastapi import APIRouter, HTTPException, Request
from pdf_reader import open_pdf

from ..analysis.schemas import AnalyzeRequest, AnalyzeResponse
from ..analysis.workflow import analyze_paper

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
