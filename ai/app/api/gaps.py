"""Internal M5 endpoint: accepts snapshots, returns candidates or a safe trace-bearing failure."""
import json
import asyncio

from fastapi import APIRouter, Request
from ..gaps.runtime import configuration_issues, ProviderFailure
from fastapi.responses import JSONResponse

from ..gaps.schemas import GenerateGapsRequest, GenerateGapsResponse
from ..gaps.workflow import GRAPH_VERSION, GapWorkflowFailure, run_gap_workflow

router = APIRouter(prefix="/api/v1/gaps", tags=["gaps"])


def preserve_validation_contract(app):
    """Keep M5's detail envelope when other modules install global handlers."""
    from fastapi.exceptions import RequestValidationError
    previous = app.exception_handlers[RequestValidationError]

    @app.exception_handler(RequestValidationError)
    async def validation_handler(request, error):
        if request.url.path.startswith("/api/v1/gaps/"):
            return JSONResponse(status_code=422, content={"detail": [
                {"loc": list(e["loc"]), "type": e["type"], "msg": e["msg"]} for e in error.errors()]})
        return await previous(request, error)


@router.post("/generate", response_model=GenerateGapsResponse)
async def generate_gaps(request: GenerateGapsRequest, http_request: Request):
    size = len(json.dumps(request.model_dump(mode="json", by_alias=True), ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    if size > 120000:
        return JSONResponse(status_code=413, content={"runId": str(request.run_id), "errorCode": "GAP_INPUT_TOO_LARGE",
            "message": "The snapshot exceeds 120000 UTF-8 bytes; select fewer papers.", "graphVersion": GRAPH_VERSION, "workflowTrace": []})
    try:
        if configuration_issues():
            raise GapWorkflowFailure(request.run_id, "GAP_ENGINE_NOT_READY", [])
        async with http_request.app.state.m5_limiter.admit():
            async def disconnected():
                while True:
                    if (await http_request.receive())["type"] == "http.disconnect":
                        return
            work = asyncio.create_task(run_gap_workflow(request))
            disconnect = asyncio.create_task(disconnected())
            try:
                done, _ = await asyncio.wait({work, disconnect}, return_when=asyncio.FIRST_COMPLETED)
                if work in done:
                    return await work
                return JSONResponse(status_code=499, content={"runId": str(request.run_id),
                    "errorCode": "GAP_CLIENT_DISCONNECTED", "message": "The caller disconnected.",
                    "graphVersion": GRAPH_VERSION, "workflowTrace": []})
            finally:
                for task in (work, disconnect):
                    if not task.done():
                        task.cancel()
                await asyncio.gather(work, disconnect, return_exceptions=True)
    except ProviderFailure as exc:
        failure = GapWorkflowFailure(request.run_id, exc.error_code, [])
        return JSONResponse(status_code=failure.status_code, content=failure.body(), headers={"Retry-After": "1"})
    except GapWorkflowFailure as exc:
        return JSONResponse(status_code=exc.status_code, content=exc.body())


@router.get("/readiness")
async def readiness():
    issues = configuration_issues()
    return JSONResponse(status_code=503 if issues else 200,
                        content={"configured": not issues, "providerVerified": False, "reasons": issues})
