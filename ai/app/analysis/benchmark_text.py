"""Enforce time and size bounds for public document reads."""

import asyncio
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from urllib.parse import urlsplit

import httpx

from ..core.open_access import MAX_PDF_BYTES
from ..core.open_access import is_public_http_url as _is_public_http_url

_PUBLIC_URL_TIMEOUT_SECONDS = 13
_DOCUMENT_TIMERS = ContextVar('document_timers', default=())


@asynccontextmanager
async def document_read_budget(seconds):
    async with asyncio.timeout(seconds) as timer:
        token = _DOCUMENT_TIMERS.set((*_DOCUMENT_TIMERS.get(), (asyncio.current_task(), timer)))
        try:
            yield
        finally:
            _DOCUMENT_TIMERS.reset(token)


@contextmanager
def pause_document_budget():
    task = asyncio.current_task()
    clock = asyncio.get_running_loop().time
    saved = []
    for owner, timer in _DOCUMENT_TIMERS.get():
        if owner is task and (deadline := timer.when()) is not None and not timer.expired():
            saved.append((timer, max(0, deadline - clock())))
            timer.reschedule(None)
    try:
        yield
    finally:
        now = clock()
        for timer, left in saved:
            timer.reschedule(now + left)


async def _validate_public_url(url):
    # The request is admitted only after DNS verifies public addresses for this hop.
    with pause_document_budget():
        async with asyncio.timeout(_PUBLIC_URL_TIMEOUT_SECONDS):
            return await asyncio.to_thread(_is_public_http_url, url)


async def fetch_benchmark_resource(client, url, *, pdf=False, allow_request=None, request_headers=None,
                                   max_bytes=MAX_PDF_BYTES, on_http_error=None):
    """Read a public document with bounded redirects and response size."""
    current = url
    try:
        for hop in range(3):
            if urlsplit(current).username or not await _validate_public_url(current):
                return None
            if allow_request is not None and not await allow_request(current):
                return None
            options = {'headers': request_headers} if hop == 0 and request_headers else {}
            async with document_read_budget(7), client.stream('GET', current, follow_redirects=False, **options) as response:
                if response.next_request:
                    current = str(response.next_request.url)
                    continue
                if not response.is_success:
                    if on_http_error is not None and hop == 0:
                        on_http_error(response)
                    return None
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > max_bytes or (pdf and len(body) >= 5 and not body.startswith(b'%PDF-')):
                        return None
                if body and (not pdf or body.startswith(b'%PDF-')):
                    return current, bytes(body)
                return None
    except (httpx.HTTPError, RuntimeError, ValueError, TimeoutError):
        return None
    return None
