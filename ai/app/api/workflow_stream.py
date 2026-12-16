"""Stream workflow milestones and one terminal event over SSE."""
import asyncio
import json
from contextlib import suppress

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse

from ..core.llm.fallback import fallback_progress


def workflow_stream(work):
    async def events():
        queue = asyncio.Queue()

        def progress(phase):
            queue.put_nowait({"type": "progress", "phase": phase})

        async def run():
            token = fallback_progress.set(progress)
            try:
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
