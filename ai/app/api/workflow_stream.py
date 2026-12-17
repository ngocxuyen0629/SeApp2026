"""Stream workflow milestones and one terminal event over SSE."""
import asyncio
import json
from contextlib import suppress
from hmac import compare_digest
from uuid import UUID

from fastapi import HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse

from ..core.llm.fallback import fallback_progress
from ..core.config import settings
from ..core.workflow_checkpoint import checkpoint_run


def workflow_stream(work, request: Request):
    run_id = None
    raw_run = request.headers.get("X-Workflow-Run")
    key = settings.clarification_service_key
    if raw_run and key and compare_digest(request.headers.get("X-Service-Key", "").encode(),
                                         key.get_secret_value().encode()):
        with suppress(ValueError):
            run_id = UUID(raw_run)

    async def events():
        queue = asyncio.Queue()

        def progress(phase):
            queue.put_nowait({"type": "progress", "phase": phase})

        async def run():
            token = fallback_progress.set(progress)
            try:
                with checkpoint_run(run_id):
                    result = await work(progress)
                event = {"type": "result", "data": jsonable_encoder(result)}
            except HTTPException as exc:
                event = {"type": "error", "status": exc.status_code,
                         "data": getattr(exc, "stream_error", {"message": exc.detail})}
            except Exception:
                event = {"type": "error", "status": 502, "data": {"message": "The AI workflow failed."}}
            finally:
                fallback_progress.reset(token)
            queue.put_nowait(event)

        task = asyncio.create_task(run())
        try:
            while True:
                event = await queue.get()
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                if event["type"] != "progress":
                    break
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})
