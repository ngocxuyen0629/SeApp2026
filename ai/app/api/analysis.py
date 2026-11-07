"""HTTP contract of the paper analysis endpoint."""
from fastapi import APIRouter

from ..analysis.schemas import AnalyzeRequest, AnalyzeResponse
from ..analysis.service import analyze_paper

router = APIRouter(prefix="/api/v1/papers", tags=["papers"])


@router.post("/analyze", response_model=AnalyzeResponse)
async def analyze(req: AnalyzeRequest) -> AnalyzeResponse:
    return await analyze_paper(req)
