"""Retry eligible model calls on the configured NVIDIA endpoint."""

import asyncio
import logging
from collections.abc import Callable
from contextvars import ContextVar

import httpx
from openai import APIConnectionError, APITimeoutError

from ..config import settings
from .factory import create_chat_model

log = logging.getLogger(__name__)
fallback_progress: ContextVar[Callable[[str], None] | None] = ContextVar("fallback_progress", default=None)


def is_transient_provider_error(error: Exception) -> bool:
    while error is not None:
        if isinstance(error, (APIConnectionError, httpx.TransportError, ConnectionError, TimeoutError)):
            return True
        status = getattr(error, "status_code", None) or getattr(getattr(error, "response", None), "status_code", None)
        if status in (408, 429, 500, 502, 503, 504):
            return True
        error = error.__cause__
    return False


def nvidia_fallback_enabled() -> bool:
    return bool(settings.nvidia_api_key and settings.nvidia_api_key.get_secret_value().strip()
                and settings.nvidia_base_url.strip() and settings.nvidia_model.strip())


def primary_unavailable(error: Exception) -> bool:
    unavailable = False
    while error is not None:
        if isinstance(error, (APITimeoutError, httpx.TimeoutException, TimeoutError)):
            return False
        if isinstance(error, (APIConnectionError, httpx.NetworkError, httpx.RemoteProtocolError, ConnectionError)):
            unavailable = True
        status = getattr(error, "status_code", None) or getattr(getattr(error, "response", None), "status_code", None)
        if status in (502, 503, 504):
            unavailable = True
        if status == 429 and getattr(error, "code", None) == "insufficient_quota":
            unavailable = True
        error = error.__cause__
    return unavailable


async def invoke_with_nvidia_fallback(invoke_primary, messages, *, max_tokens, fallback_timeout=35,
                                      tool=None, tools=None, tool_choice=None, on_switch=None,
                                      backup_messages=None, label, can_fallback=True):
    try:
        return await invoke_primary(messages)
    except Exception as error:
        if not can_fallback or not nvidia_fallback_enabled() or not primary_unavailable(error):
            raise
        log.warning("Switching %s to NVIDIA after %s", label, type(error).__name__)

    backup = create_chat_model(base_url=settings.nvidia_base_url, api_key=settings.nvidia_api_key.get_secret_value(),
                               model=settings.nvidia_model, max_tokens=max_tokens, timeout=fallback_timeout)
    if tool:
        backup = backup.bind_tools([tool], tool_choice={"type": "function", "function": {"name": tool["function"]["name"]}})
    elif tools:
        backup = backup.bind_tools(tools, tool_choice=tool_choice, parallel_tool_calls=False)
    if on_switch:
        on_switch()
    if progress := fallback_progress.get():
        progress("model_fallback")
    try:
        async with asyncio.timeout(fallback_timeout):
            return await backup.ainvoke(
                messages if backup_messages is None else backup_messages,
                extra_body={"chat_template_kwargs": {"enable_thinking": False}},
            )
    except Exception as error:
        log.warning("NVIDIA fallback failed for %s: %s (status=%s)",
                    label, type(error).__name__, getattr(error, "status_code", None))
        raise
