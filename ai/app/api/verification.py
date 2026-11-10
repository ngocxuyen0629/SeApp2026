"""HTTP contract of the gap verification endpoint (internal, called by the Java backend)."""

import os
from typing import Annotated

from fastapi import APIRouter, HTTPException, Security, status
from fastapi.responses import JSONResponse
from fastapi.security import APIKeyHeader

from ..directions.service import verify_gap
from ..directions.schemas import VerifyGapRequest, VerifyGapResponse

service_key_header = APIKeyHeader(name="X-Service-Key", auto_error=False)

router = APIRouter(prefix="/api/v1/verification", tags=["verification"])


def _error(status_code: int, code: str, message: str):
    return JSONResponse(status_code=status_code, content={"error": code, "message": message})


@router.post(
    "/gaps/verify",
    response_model=VerifyGapResponse,
    responses={401: {}, 422: {}, 502: {}, 503: {}, 504: {}},
)
async def verify_gap_endpoint(
    req: VerifyGapRequest,
    x_service_key: Annotated[str | None, Security(service_key_header)] = None,
) -> VerifyGapResponse:
    """Verify one research gap: counter-search, stance classification, verdict, directions."""
    expected = os.getenv("SEAPP_SERVICE_KEY", "")
    # shortcut: without SEAPP_SERVICE_KEY the internal endpoint stays open for dev; set the key in prod
    if expected and (x_service_key or "") != expected:
        return _error(status.HTTP_401_UNAUTHORIZED, "UNAUTHORIZED", "Khóa dịch vụ không hợp lệ.")
    try:
        return await verify_gap(req)
    except HTTPException as exc:
        return _error(exc.status_code, getattr(exc, "code", "M6_TIMEOUT" if exc.status_code == 504 else "M6_PROVIDER_UNAVAILABLE"), str(exc.detail))
