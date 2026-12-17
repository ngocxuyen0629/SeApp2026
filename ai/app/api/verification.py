"""HTTP contract of the gap verification endpoint (internal, called by the Java backend)."""

import os
from time import monotonic
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Request, Security, status
from fastapi.responses import JSONResponse
from fastapi.security import APIKeyHeader

from ..directions.service import verify_gap
from ..directions.schemas import VerifyGapRequest, VerifyGapResponse
from .workflow_stream import workflow_stream

service_key_header = APIKeyHeader(name="X-Service-Key", auto_error=False)

router = APIRouter(prefix="/api/v1/verification", tags=["verification"])
_progress: dict[UUID, tuple[str, float]] = {}


@router.get("/gaps/verify/{run_id}/progress")
async def verification_progress(
    run_id: UUID,
    x_service_key: Annotated[str | None, Security(service_key_header)] = None,
):
    expected = os.getenv("SEAPP_SERVICE_KEY", "")
    if expected and x_service_key != expected:
        return _error(status.HTTP_401_UNAUTHORIZED, "UNAUTHORIZED", "Invalid service key.")
    phase, started = _progress.get(run_id, ("validating", 0))
    if phase == "downloading_pdf" and monotonic() - started >= 6:
        phase = "slow_pdf"
    return {"phase": phase}


def _error(status_code: int, code: str, message: str):
    return JSONResponse(status_code=status_code, content={"error": code, "message": message})


@router.post("/gaps/verify/stream")
async def verification_stream(
    req: VerifyGapRequest,
    request: Request,
    x_service_key: Annotated[str | None, Security(service_key_header)] = None,
):
    expected = os.getenv("SEAPP_SERVICE_KEY", "")
    if expected and x_service_key != expected:
        return _error(status.HTTP_401_UNAUTHORIZED, "UNAUTHORIZED", "Invalid service key.")

    async def run(progress):
        try:
            return await verify_gap(req, progress=progress)
        except HTTPException as exc:
            exc.stream_error = {"error": getattr(exc, "code", "M6_PROVIDER_UNAVAILABLE"), "message": exc.detail}
            raise

    return workflow_stream(run, request)


@router.post(
    "/gaps/verify",
    response_model=VerifyGapResponse,
    responses={401: {}, 422: {}, 502: {}, 503: {}, 504: {}},
)
async def verify_gap_endpoint(
    req: VerifyGapRequest,
    x_service_key: Annotated[str | None, Security(service_key_header)] = None,
    x_verification_run: Annotated[UUID | None, Header()] = None,
) -> VerifyGapResponse:
    """Verify one research gap: counter-search, stance classification, verdict, directions."""
    expected = os.getenv("SEAPP_SERVICE_KEY", "")
    # shortcut: without SEAPP_SERVICE_KEY the internal endpoint stays open for dev; set the key in prod
    if expected and (x_service_key or "") != expected:
        return _error(status.HTTP_401_UNAUTHORIZED, "UNAUTHORIZED", "Invalid service key.")

    def update(phase: str):
        _progress[x_verification_run] = (phase, monotonic())

    try:
        return await verify_gap(req, progress=update) if x_verification_run else await verify_gap(req)
    except HTTPException as exc:
        return _error(exc.status_code, getattr(exc, "code", "M6_TIMEOUT" if exc.status_code == 504 else "M6_PROVIDER_UNAVAILABLE"), str(exc.detail))
    finally:
        _progress.pop(x_verification_run, None)
