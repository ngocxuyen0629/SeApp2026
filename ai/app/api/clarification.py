"""Internal HTTP API for SEApp M2, mounted into the AI service (`app.main`)."""

import asyncio
import json
import logging
import os
import secrets
import httpx
from pathlib import Path
from typing import Annotated
from uuid import UUID

from dotenv import dotenv_values
from fastapi import APIRouter, Depends, FastAPI, Query, Security
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.security import APIKeyHeader

from ..clarification.schemas import (
    ActionRequest,
    CreateSession,
    ErrorView,
    MessagePage,
    ProfilePage,
    RetryRequest,
    SessionView,
    TurnRequest,
    pending_view,
    profile_view,
)
from ..clarification.runtime import ApiRuntime
from ..clarification.config import load_settings
from ..core.errors import ApiProblem
from ..core.llm.factory import create_chat_model
from ..workspace import WorkspaceRequest, WorkspacePlan, plan_action
from ..workspace_report import (
    PaperSummaryRequest, ReportRequest, ReportResponse, stream_paper_summary, stream_research_report, write_report,
)
from ..papers.schemas import PaperMetadata, SourceRequest
from ..papers.semantic_scholar_client import SemanticScholarBusy
from ..papers.workflow import discover


def clarification_stream(operation):
    async def events():
        loop = asyncio.get_running_loop()
        queue = asyncio.Queue()
        connected = True

        def send(event):
            if connected:
                queue.put_nowait(event)

        def emit(event):
            if connected:
                loop.call_soon_threadsafe(send, event)

        def run():
            try:
                view = operation(emit)
                emit({"type": "done", "view": view.model_dump(mode="json", by_alias=True)})
            except ApiProblem as error:
                emit({"type": "error", "status": error.status, "code": error.code, "message": error.message})
            except Exception as error:
                logging.getLogger(__name__).error("Clarification stream failed: %s", type(error).__name__)
                emit({"type": "error", "status": 502, "message": "The clarification turn was interrupted."})

        # A disconnected tab must not cancel or re-run the persisted turn.
        loop.run_in_executor(None, run)
        try:
            while True:
                event = await queue.get()
                yield json.dumps(event, ensure_ascii=False) + "\n"
                if event["type"] in {"done", "error"}:
                    break
        finally:
            connected = False

    return StreamingResponse(events(), media_type="application/x-ndjson")


def create_router(runtime: ApiRuntime) -> APIRouter:
    service_key_header = APIKeyHeader(name="X-Service-Key", auto_error=False)

    def authorize(x_service_key: Annotated[str | None, Security(service_key_header)]):
        if not runtime.service_key:
            raise ApiProblem(503, "SERVICE_NOT_CONFIGURED", "The internal service key is not configured.")
        if not x_service_key or not secrets.compare_digest(
            x_service_key.encode(), runtime.service_key.encode()
        ):
            raise ApiProblem(401, "UNAUTHORIZED", "Invalid service key.")

    router = APIRouter(
        prefix="/api/v1/clarification/projects/{project_id}/sessions",
        tags=["clarification"],
        lifespan=runtime.lifespan,
        dependencies=[Depends(authorize)],
        responses={
            status: {"model": ErrorView} for status in (400, 401, 404, 409, 422, 502, 503, 504)
        },
    )

    @router.post("/plan", response_model=WorkspacePlan)
    async def plan(project_id: UUID, request: WorkspaceRequest):
        if runtime.settings.offline or runtime.settings.api_key is None:
            raise ApiProblem(503, "LLM_NOT_CONFIGURED", "No model is configured for the workspace chat.")
        model = create_chat_model(
            base_url=runtime.settings.base_url, api_key=runtime.settings.require_api_key(),
            model=runtime.settings.model, max_tokens=2048, timeout=60,
            http_client=runtime.http_client, http_async_client=runtime.http_async_client,
        )
        return await plan_action(request, model)

    @router.post("/report", response_model=ReportResponse)
    async def report(project_id: UUID, request: ReportRequest):
        if runtime.settings.offline or runtime.settings.api_key is None:
            raise ApiProblem(503, "LLM_NOT_CONFIGURED", "No model is configured for workspace commentary.")
        model = create_chat_model(
            base_url=runtime.settings.base_url, api_key=runtime.settings.require_api_key(),
            model=runtime.settings.model, max_tokens=4096, timeout=60,
            http_client=runtime.http_client, http_async_client=runtime.http_async_client,
        )
        return await write_report(request, model)

    @router.post("/report/stream")
    async def research_report_stream(project_id: UUID, request: ReportRequest):
        if runtime.settings.offline or runtime.settings.api_key is None:
            raise ApiProblem(503, "LLM_NOT_CONFIGURED", "No model is configured for workspace commentary.")
        model = create_chat_model(
            base_url=runtime.settings.base_url, api_key=runtime.settings.require_api_key(),
            model=runtime.settings.model, max_tokens=4096, timeout=60,
            http_client=runtime.http_client, http_async_client=runtime.http_async_client,
        )
        return StreamingResponse(stream_research_report(request, model), media_type="application/x-ndjson")

    @router.post("/paper-summary/stream")
    async def paper_summary(project_id: UUID, request: PaperSummaryRequest):
        if runtime.settings.offline or runtime.settings.api_key is None:
            raise ApiProblem(503, "LLM_NOT_CONFIGURED", "No model is configured for the literature summary.")
        model = create_chat_model(
            base_url=runtime.settings.base_url, api_key=runtime.settings.require_api_key(),
            model=runtime.settings.model, max_tokens=768, timeout=60,
            http_client=runtime.http_client, http_async_client=runtime.http_async_client,
        )
        return StreamingResponse(stream_paper_summary(request, model), media_type="application/x-ndjson")

    @router.post("/sources", response_model=list[PaperMetadata])
    async def sources(project_id: UUID, request: SourceRequest):
        try:
            return await discover(request)
        except SemanticScholarBusy:
            raise ApiProblem(502, "SOURCE_UNAVAILABLE", "The literature source is rate limiting requests. Please try again later.") from None
        except httpx.HTTPStatusError as error:
            message = "The literature source is rate limiting requests. Please try again later." if error.response.status_code == 429 else "The literature source did not return results."
            raise ApiProblem(502, "SOURCE_UNAVAILABLE", message) from None
        except httpx.RequestError:
            raise ApiProblem(502, "SOURCE_UNAVAILABLE", "Could not connect to the literature source.") from None
        except (ValueError, KeyError, TypeError):
            raise ApiProblem(502, "SOURCE_INVALID_RESPONSE", "The literature source returned invalid data.") from None
        except LookupError:
            raise ApiProblem(422, "SOURCE_SEED_NOT_FOUND", "Semantic Scholar does not have the seed papers, or the same paper is in both the keep and avoid groups. Please choose other papers.") from None

    @router.post("", response_model=SessionView, status_code=201)
    def create(project_id: UUID, request: CreateSession):
        return runtime.create(project_id, request)

    @router.get("/{session_id}", response_model=SessionView)
    def get_session(project_id: UUID, session_id: UUID):
        with runtime.locked(project_id, session_id) as (store, session):
            return runtime.view(store, session)

    @router.post("/{session_id}/turns", response_model=SessionView)
    def turn(project_id: UUID, session_id: UUID, request: TurnRequest):
        return runtime.turn(project_id, session_id, request)

    @router.post("/{session_id}/turns/stream")
    def stream_turn(project_id: UUID, session_id: UUID, request: TurnRequest):
        return clarification_stream(lambda emit: runtime.turn(project_id, session_id, request, emit))

    @router.post("/{session_id}/actions", response_model=SessionView)
    def action(project_id: UUID, session_id: UUID, request: ActionRequest):
        return runtime.action(project_id, session_id, request)

    @router.post("/{session_id}/retry", response_model=SessionView)
    def retry(project_id: UUID, session_id: UUID, request: RetryRequest):
        return runtime.retry(project_id, session_id, request)

    @router.post("/{session_id}/retry/stream")
    def stream_retry(project_id: UUID, session_id: UUID, request: RetryRequest):
        return clarification_stream(lambda emit: runtime.retry(project_id, session_id, request, emit))

    @router.get("/{session_id}/messages", response_model=MessagePage)
    def messages(
        project_id: UUID,
        session_id: UUID,
        after_sequence: int = Query(0, alias="afterSequence", ge=0),
        limit: int = Query(100, ge=1, le=100),
    ):
        with runtime.locked(project_id, session_id) as (store, _):
            items = store.message_page(after_sequence=after_sequence, limit=limit)
            return MessagePage(
                items=items, next_after_sequence=items[-1].sequence if items else after_sequence
            )

    @router.get("/{session_id}/profiles", response_model=ProfilePage)
    def profiles(
        project_id: UUID,
        session_id: UUID,
        after_version: int = Query(0, alias="afterVersion", ge=0),
        limit: int = Query(100, ge=1, le=100),
    ):
        with runtime.locked(project_id, session_id) as (store, _):
            items = store.list_profiles(session_id, after_version=after_version, limit=limit)
            return ProfilePage(
                items=[profile_view(p) for p in items],
                next_after_version=items[-1].version if items else after_version,
            )

    return router


def install_error_handlers(app: FastAPI):
    @app.exception_handler(ApiProblem)
    async def problem_handler(_, error):
        body = {"errorCode": error.code, "message": error.message}
        if error.session is not None:
            pending = pending_view(error.session)
            body.update(
                sessionId=str(error.session.id),
                revision=error.session.revision,
                pendingTurn=pending.model_dump(mode="json", by_alias=True) if pending else None,
            )
        return JSONResponse(body, status_code=error.status)

    @app.exception_handler(RequestValidationError)
    async def validation_handler(_, error):
        # FastAPI's default includes the rejected input, which may contain credentials.
        details = [{"location": list(item["loc"]), "type": item["type"]} for item in error.errors()]
        return JSONResponse(
            {
                "errorCode": "VALIDATION_FAILED",
                "message": "Invalid data.",
                "details": details,
            },
            status_code=422,
        )


def _default_env_file() -> Path | None:
    """Reuse the repo-level .env when the service is started from `ai/` or repo root."""
    for candidate in (Path(".env"), Path("../.env")):
        if candidate.is_file():
            return candidate
    return None


def create_runtime(
    *,
    settings=None,
    data_dir=None,
    service_key=None,
    llm_factory=None,
    env_file: Path | None = None,
) -> ApiRuntime:
    """Build the clarification runtime; environment variables win over the .env file."""
    env_file = _default_env_file() if env_file is None else env_file
    values = dotenv_values(env_file, encoding="utf-8-sig", interpolate=False) if env_file else {}

    def setting(name, default=""):
        return os.environ.get(name, values.get(name, default)) or ""

    offline = setting("CLARIFICATION_OFFLINE", "false").lower()
    if offline not in {"true", "false"}:
        raise ValueError("CLARIFICATION_OFFLINE must be true or false")
    settings = settings or load_settings(offline=offline == "true", env_file=env_file)
    key = service_key if service_key is not None else setting("CLARIFICATION_SERVICE_KEY")
    directory = Path(
        data_dir if data_dir is not None else setting("CLARIFICATION_DATA_DIR", "data")
    )
    return ApiRuntime(settings, directory, key, llm_factory)


def mount(
    app: FastAPI,
    *,
    runtime: ApiRuntime | None = None,
    env_file: Path | None = None,
) -> ApiRuntime:
    """Attach the clarification router and error handlers to an existing FastAPI app."""
    runtime = runtime or create_runtime(env_file=env_file)
    install_error_handlers(app)
    app.include_router(create_router(runtime))

    @app.get("/health/clarification", tags=["health"])
    def health():
        return {"status": "ok", "module": "clarification", "offline": runtime.settings.offline}

    return runtime
