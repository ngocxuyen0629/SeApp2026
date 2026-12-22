"""M5 admission, provider attempt budget and metadata-only telemetry."""
import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import json
import logging
import math
import random
import time
from openai import APITimeoutError

from ..core.config import settings
from ..core.llm.fallback import invoke_with_nvidia_fallback
from ..core.llm.usage import token_usage

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)
if not logger.handlers:
    logger.addHandler(logging.StreamHandler())


class ProviderFailure(Exception):
    def __init__(self, code):
        self.error_code = code
        super().__init__(code)


def configuration_issues():
    issues = []
    if not settings.llm_api_key or not settings.llm_api_key.get_secret_value().strip():
        issues.append("MISSING_API_KEY")
    if not settings.llm_base_url.strip():
        issues.append("MISSING_BASE_URL")
    if not (settings.m5_llm_model or settings.llm_model).strip():
        issues.append("MISSING_MODEL")
    for key in ("m5_llm_timeout_seconds", "m5_graph_timeout_seconds", "m5_llm_max_tokens", "m5_max_concurrent_runs"):
        value = getattr(settings, key)
        if not math.isfinite(value) or value <= 0:
            issues.append("INVALID_" + key.upper())
    return issues


class GapRunLimiter:
    def __init__(self, limit):
        self.limit = limit
        self.active = 0

    @asynccontextmanager
    async def admit(self):
        # No await between checking and reserving: atomic in the app's event loop.
        if self.active >= self.limit:
            raise ProviderFailure("GAP_ENGINE_BUSY")
        self.active += 1
        try:
            yield
        finally:
            self.active -= 1


def retry_delay(headers):
    raw = headers.get("retry-after")
    if raw is None:
        return random.uniform(0.5, 1.5)
    try:
        value = float(raw)
    except ValueError:
        try:
            value = (parsedate_to_datetime(raw) - datetime.now(timezone.utc)).total_seconds()
        except (ValueError, TypeError, OverflowError):
            return None
    return max(0, value) if math.isfinite(value) and value <= 5 else None


async def provider_call(runtime, deadline, node, kwargs):
    async def invoke_primary(messages):
        return await _invoke_primary(runtime, deadline, node, kwargs, messages)

    try:
        async with asyncio.timeout(max(0, deadline - time.monotonic())):
            return await invoke_with_nvidia_fallback(
                invoke_primary, kwargs["messages"],
                tool=next(t for t in kwargs["tools"] if t["function"]["name"] == kwargs["tool_choice"]),
                max_tokens=settings.m5_llm_max_tokens, label=f"M5 {node}",
            )
    except (ProviderFailure, TimeoutError):
        raise
    except Exception as exc:
        raise ProviderFailure("GAP_PROVIDER_UNAVAILABLE") from exc


async def _invoke_primary(runtime, deadline, node, kwargs, messages):
    while True:
        if runtime.get("providerAttempts", 0) >= 5:
            raise ProviderFailure("GAP_PROVIDER_UNAVAILABLE")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ProviderFailure("GAP_AI_TIMEOUT")
        runtime["providerAttempts"] = runtime.get("providerAttempts", 0) + 1
        started = time.monotonic()
        message = None
        error = None
        request_id = None
        try:
            async with asyncio.timeout(min(settings.m5_llm_timeout_seconds, remaining)):
                message = await runtime["client"].bind_tools(
                    kwargs["tools"], tool_choice=kwargs["tool_choice"]
                ).ainvoke(messages)
            return message
        except APITimeoutError as exc:
            error = "GAP_AI_TIMEOUT"
            raise ProviderFailure(error) from exc
        except (TimeoutError, asyncio.CancelledError):
            error = "GAP_AI_TIMEOUT"
            raise
        except Exception as exc:
            request_id = getattr(exc, "request_id", None)
            status = getattr(exc, "status_code", None)
            response = getattr(exc, "response", None)
            status = status or getattr(response, "status_code", None)
            headers = getattr(response, "headers", {})
            if status in {401, 402, 403, 404, 400}:
                error = "GAP_PROVIDER_CONFIGURATION_ERROR"
            elif status in {429, 500, 502, 503, 504, 529}:
                error = "GAP_PROVIDER_UNAVAILABLE"
                delay = retry_delay(headers)
                if (not runtime.get("transientRetries", 0) and delay is not None
                        and deadline - time.monotonic() > delay + 1):
                    runtime["transientRetries"] = 1
                    await asyncio.sleep(delay)
                    continue
            else:
                error = "AI_SERVICE_ERROR"
            raise ProviderFailure(error) from exc
        finally:
            fields = token_usage(message)
            metrics = {"event": "m5_attempt", "runId": runtime.get("runId"), "invocationId": runtime.get("invocationId"),
                       "node": node, "attempt": runtime["providerAttempts"],
                       "model": runtime.get("activeModel", runtime["model"]),
                       "promptVersion": runtime.get("promptVersion"), "graphVersion": runtime.get("graphVersion"),
                       "providerRequestId": getattr(message, "_request_id", None) or request_id,
                       "elapsedMs": round((time.monotonic() - started) * 1000),
                       "status": "FAILED" if error else "COMPLETED", "errorCode": error, **fields}
            runtime.setdefault("metrics", []).append(metrics)
            logger.info(json.dumps(metrics))


class M5BodyLimit:
    """Buffer at most 1 MiB before FastAPI parses this one endpoint."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("method") != "POST" or scope.get("path") not in {"/api/v1/gaps/generate", "/api/v1/gaps/generate/stream"}:
            return await self.app(scope, receive, send)
        from fastapi.responses import JSONResponse
        from .workflow import GRAPH_VERSION
        chunks, size = [], 0
        while True:
            msg = await receive()
            if msg["type"] == "http.disconnect":
                return
            size += len(msg.get("body", b""))
            if size > 1048576:
                response = JSONResponse(status_code=413, content={"runId": None, "errorCode": "GAP_INPUT_TOO_LARGE",
                    "message": "Request body exceeds 1048576 bytes.", "graphVersion": GRAPH_VERSION, "workflowTrace": []})
                return await response(scope, receive, send)
            chunks.append(msg.get("body", b""))
            if not msg.get("more_body", False):
                break
        delivered = False
        async def replay():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": b"".join(chunks), "more_body": False}
            return await receive()
        await self.app(scope, replay, send)
