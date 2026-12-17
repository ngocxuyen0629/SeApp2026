"""HTTP contract of the paper analysis endpoint."""
from fastapi import APIRouter, Header, HTTPException, Path, Query, Request
from fastapi.responses import FileResponse
from processed_pdf import open_pdf
from processed_pdf.archive import archived_pdf_path

from ..analysis.key_findings import (
    MISSING_CITATION, KeyFindingsRequest, KeyFindingsResponse, MissingComparisonCitation, write_key_findings,
)
from ..analysis.schemas import AnalyzeRequest, AnalyzeResponse
from ..analysis.workflow import analyze_paper
from ..core.paper_identity import title_key
from .papers import _require_service_key
from .workflow_stream import workflow_stream

router = APIRouter(prefix="/api/v1/papers", tags=["papers"])


@router.post("/analyze", response_model=AnalyzeResponse)
async def analyze(req: AnalyzeRequest, request: Request) -> AnalyzeResponse:
    return await analyze_paper(req, http_client=getattr(request.app.state, "paper_analysis_http_client", None))


@router.post("/analyze/stream")
async def analyze_stream(req: AnalyzeRequest, request: Request):
    http_client = getattr(request.app.state, "paper_analysis_http_client", None)
    return workflow_stream(lambda progress: analyze_paper(req, progress, http_client=http_client), request)


@router.post("/key-findings", response_model=KeyFindingsResponse)
async def key_findings(req: KeyFindingsRequest) -> KeyFindingsResponse:
    return await _write_key_findings(req)


@router.post("/key-findings/stream")
async def key_findings_stream(req: KeyFindingsRequest, request: Request):
    return workflow_stream(lambda progress: _write_key_findings(req, progress), request)


async def _write_key_findings(req: KeyFindingsRequest, progress=None) -> KeyFindingsResponse:
    try:
        return await write_key_findings(req, progress)
    except MissingComparisonCitation as exc:
        raise HTTPException(502, f"{MISSING_CITATION}: {exc}") from exc
    except Exception as exc:
        raise HTTPException(502, "Could not write cited key findings.") from exc


@router.get("/citation-pdfs/{digest}/file", include_in_schema=False)
async def citation_pdf(digest: str = Path(pattern=r"^[0-9a-f]{64}$"), x_service_key: str = Header(default="")):
    _require_service_key(x_service_key)
    path = archived_pdf_path(digest)
    if path is None or not path.is_file():
        raise HTTPException(404, "The analyzed PDF is unavailable.")
    return FileResponse(path, media_type="application/pdf")


@router.post("/pdf-metadata")
async def pdf_metadata(request: Request, expected_title: str | None = Query(default=None, alias="expectedTitle")):
    pdf = bytearray()
    async for chunk in request.stream():
        if len(pdf) + len(chunk) > 20 * 1024 * 1024:
            raise HTTPException(413, "PDF exceeds 20 MiB")
        pdf.extend(chunk)
    try:
        with open_pdf(bytes(pdf)) as document:
            metadata = document.metadata or {}
            result = {"title": metadata.get("title"), "author": metadata.get("author")}
            if expected_title is not None:
                result["titleMatches"] = _matches_pdf_title(document, metadata.get("title"), expected_title)
    except (RuntimeError, ValueError):
        return {}
    return result


def _matches_pdf_title(document, embedded_title, expected_title):
    expected = title_key(expected_title)
    if not expected:
        return False
    if title_key(embedded_title or "") == expected:
        return True
    # Titles can wrap across separate blocks; avoid accepting a mention buried in body text or references.
    for index in range(min(len(document), 2)):
        page = document[index]
        lines = [
            title_key(line)
            for block in page.get_text("blocks", sort=True)
            if block[1] < page.rect.height * 0.4 and block[6] == 0
            for line in block[4].splitlines()
            if line.strip()
        ]
        if any("".join(lines[start:start + width]) == expected
               for start in range(len(lines)) for width in range(1, 5)):
            return True
    return False
