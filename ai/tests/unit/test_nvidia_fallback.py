import asyncio
import time
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage, AIMessageChunk
from openai import APIConnectionError, APIStatusError, APITimeoutError
from pydantic import BaseModel, SecretStr

from app.analysis import extraction
from app.api.workflow_stream import workflow_stream
from app.clarification.llm import GatewayLlmClient, call_with_retry
from app.clarification.models import GroundedComposition, LlmContext, Settings, WebSource
from app.core.llm import fallback
from app.core.llm.structured import decode_tool_containers
from app.directions import service as verification
from app.gaps.runtime import provider_call


def test_keeps_a_successful_primary_response(monkeypatch):
    primary = Mock(ainvoke=AsyncMock(return_value="primary result"))
    create_backup = Mock()
    monkeypatch.setattr(fallback.settings, "nvidia_api_key", SecretStr("test-key"))
    monkeypatch.setattr(fallback, "create_chat_model", create_backup)
    result = asyncio.run(fallback.invoke_with_nvidia_fallback(
        primary.ainvoke, ["prompt"], max_tokens=100, label="test",
    ))
    assert result == "primary result"
    create_backup.assert_not_called()


def test_stream_announces_fallback_before_emitting_the_successful_result(monkeypatch):
    class Result(BaseModel):
        text: str

    async def work(progress):
        return await fallback.invoke_with_nvidia_fallback(
            primary.ainvoke, ["prompt"], max_tokens=100, label="test",
        )

    primary = Mock(ainvoke=AsyncMock(side_effect=APIConnectionError(request=httpx.Request("POST", "https://primary.example"))))
    backup = Mock(ainvoke=AsyncMock(return_value=Result(text="ready")))
    monkeypatch.setattr(fallback.settings, "nvidia_api_key", SecretStr("test-key"))
    monkeypatch.setattr(fallback, "create_chat_model", Mock(return_value=backup))
    app = FastAPI()

    @app.post("/stream")
    async def stream(request: Request):
        return workflow_stream(work, request)

    with TestClient(app) as client:
        response = client.post("/stream")
    assert response.status_code == 200
    events = [line for line in response.text.splitlines() if line.startswith("data: ")]
    assert '"phase": "model_fallback"' in events[0]
    assert '"type": "result"' in events[1]
    assert len(events) == 2


def test_does_not_start_fallback_after_workflow_deadline(monkeypatch):
    async def wait_for_deadline(messages):
        await asyncio.Event().wait()

    async def run():
        async with asyncio.timeout(0):
            await fallback.invoke_with_nvidia_fallback(
                wait_for_deadline, ["prompt"], max_tokens=100, label="test",
            )

    create_backup = Mock()
    monkeypatch.setattr(fallback.settings, "nvidia_api_key", SecretStr("test-key"))
    monkeypatch.setattr(fallback, "create_chat_model", create_backup)
    with pytest.raises(TimeoutError):
        asyncio.run(run())
    create_backup.assert_not_called()


def test_decodes_nested_tool_arrays_without_coercing_plain_text_or_numbers():
    schema = {"type": "object", "$defs": {
        "Anchor": {"type": "object", "properties": {
            "evidence_ids": {"type": "array"}, "text": {"type": "string"},
        }},
    }, "properties": {
        "citation_anchors": {"type": "array", "items": {"$ref": "#/$defs/Anchor"}},
        "known_limitations": {"type": "array"}, "confidence": {"type": "number"},
    }}
    raw = {"citation_anchors": '[{"text":"[1]","evidence_ids":"[\\"E1\\"]"}]',
           "known_limitations": '["Abstract only."]', "confidence": "1"}
    assert decode_tool_containers(raw, schema) == {
        "citation_anchors": [{"text": "[1]", "evidence_ids": ["E1"]}],
        "known_limitations": ["Abstract only."], "confidence": "1",
    }


@pytest.mark.parametrize(("status", "code", "switches"), [
    (None, None, True), ("timeout", None, False), (429, "rate_limit_exceeded", False),
    (429, "insufficient_quota", True), (503, None, True), (400, "context_length_exceeded", False),
])
def test_uses_nvidia_once_only_when_primary_is_unavailable(monkeypatch, status, code, switches):
    request = httpx.Request("POST", "https://primary.example")
    if status == "timeout":
        error = APITimeoutError(request=request)
    elif status is None:
        error = APIConnectionError(request=request)
    else:
        error = APIStatusError("Primary failed", response=httpx.Response(status, request=request), body={"code": code})
    primary = Mock(ainvoke=AsyncMock(side_effect=error))
    backup = Mock(ainvoke=AsyncMock(return_value="backup result"))
    backup.bind_tools.return_value = backup
    create_backup = Mock(return_value=backup)
    monkeypatch.setattr(fallback.settings, "nvidia_api_key", SecretStr("test-key"))
    monkeypatch.setattr(fallback, "create_chat_model", create_backup)
    tool = {"type": "function", "function": {"name": "record_analysis"}}
    messages = ["original prompt"]
    invocation = fallback.invoke_with_nvidia_fallback(
        primary.ainvoke, messages, tool=tool, max_tokens=4096, label="test extraction",
    )

    if not switches:
        with pytest.raises(type(error)):
            asyncio.run(invocation)
        create_backup.assert_not_called()
    else:
        assert asyncio.run(invocation) == "backup result"
        create_backup.assert_called_once_with(
            base_url=fallback.settings.nvidia_base_url, api_key="test-key",
            model=fallback.settings.nvidia_model, max_tokens=4096, timeout=35,
        )
        backup.bind_tools.assert_called_once_with(
            [tool], tool_choice={"type": "function", "function": {"name": "record_analysis"}},
        )
        backup.ainvoke.assert_awaited_once_with(
            messages, extra_body={"chat_template_kwargs": {"enable_thinking": False}},
        )
    primary.ainvoke.assert_awaited_once_with(messages)


@pytest.mark.parametrize("workflow", ["M4", "M6"])
@pytest.mark.parametrize("recovers", [True, False])
def test_preserves_primary_retry_before_switching(monkeypatch, workflow, recovers):
    name = "record_analysis" if workflow == "M4" else "synthesize_verification"
    result = AIMessage(content="", tool_calls=[{"name": name, "args": {"fields": {}}, "id": "tool"}])
    error = APIConnectionError(request=httpx.Request("POST", "https://primary.example"))
    primary = Mock(ainvoke=AsyncMock(side_effect=[error, result if recovers else error]))
    primary.bind_tools.return_value = primary
    backup = Mock(ainvoke=AsyncMock(return_value=result))
    backup.bind_tools.return_value = backup
    create_backup = Mock(return_value=backup)
    monkeypatch.setattr(fallback.settings, "nvidia_api_key", SecretStr("test-key"))
    monkeypatch.setattr(fallback, "create_chat_model", create_backup)

    if workflow == "M4":
        monkeypatch.setattr(extraction, "create_chat_model", Mock(return_value=primary))
        args = asyncio.run(extraction._call_tool("system", "prompt"))
    else:
        args = asyncio.run(verification._tool_call(Mock(return_value=primary), name, {"type": "object"}, "prompt"))

    assert args == {"fields": {}}
    assert primary.ainvoke.await_count == 2
    assert create_backup.call_count == (0 if recovers else 1)


def test_clarification_discards_interrupted_stream_before_switching(monkeypatch):
    events = []
    primary = Mock()
    primary.bind.return_value.bind_tools.return_value = primary
    request = httpx.Request("POST", "https://primary.example")

    async def chunks(_):
        yield AIMessageChunk(content='{"answer_blocks":[{"text":"Unfinished","source_ids":[],"source_quotes":[]},{"text":"Still')
        raise APIConnectionError(request=request)

    primary.astream.side_effect = chunks
    raw = AIMessage(content="", tool_calls=[{
        "name": "compose_clarification", "id": "backup",
        "args": {
            "answer_blocks": '[{"text":"Final answer","source_ids":[1],"source_quotes":["Evidence from the source."]}]',
            "options": "[]", "explanation": "", "search_keywords": {},
        },
    }])

    async def backup_response(*args, **kwargs):
        assert primary.astream.call_count == 2
        assert events[-2:] == [
            {"type": "reset"},
            {"type": "status", "phase": "model_fallback", "text": "Continuing with the fallback model…"},
        ]
        return raw

    backup = Mock()
    backup.bind_tools.return_value.ainvoke = AsyncMock(side_effect=backup_response)
    monkeypatch.setattr(fallback.settings, "nvidia_api_key", SecretStr("test-key"))
    monkeypatch.setattr(fallback, "create_chat_model", Mock(return_value=backup))
    gateway = object.__new__(GatewayLlmClient)
    gateway.model = primary
    gateway.settings = Settings(offline=False, web_search_enabled=False)
    gateway.on_event, gateway.event_loop = events.append, None

    source = WebSource(title="Public source", url="https://example.test", snippet="Evidence from the source.")
    context = LlmContext(phase="compose", payload='{"allow_reply":true}', visible_sources={1: source})
    result = asyncio.run(call_with_retry(
        lambda: gateway.compose(context, None),
        record_attempt=lambda: None, attempts_remaining=2, backoff=False,
    ))
    assert isinstance(result, GroundedComposition)
    assert result.answer_blocks[0].text == "Final answer"
    assert result.answer_blocks[0].source_ids == [1]
    assert events[0] == {"type": "text", "delta": "Unfinished"}
    assert len([event for event in events if event.get("phase") == "model_fallback"]) == 1


@pytest.mark.parametrize("status", [429, 503])
def test_gap_provider_retries_before_considering_fallback(monkeypatch, status):
    request = httpx.Request("POST", "https://primary.example")
    response = httpx.Response(status, request=request, headers={"retry-after": "0"})
    primary = Mock()
    primary.bind_tools.return_value.ainvoke = AsyncMock(
        side_effect=APIStatusError("Primary failed", response=response, body=None),
    )
    backup = Mock()
    backup.bind_tools.return_value.ainvoke = AsyncMock(return_value="gap result")
    create_backup = Mock(return_value=backup)
    monkeypatch.setattr(fallback.settings, "nvidia_api_key", SecretStr("test-key"))
    monkeypatch.setattr(fallback, "create_chat_model", create_backup)
    tool = {"type": "function", "function": {"name": "generate_candidates"}}
    run = provider_call({"client": primary, "model": "primary"}, time.monotonic() + 5, "generate_candidates",
                        {"tools": [tool], "tool_choice": "generate_candidates", "messages": []})
    if status == 503:
        assert asyncio.run(run) == "gap result"
        create_backup.assert_called_once()
    else:
        from app.gaps.runtime import ProviderFailure

        with pytest.raises(ProviderFailure, match="GAP_PROVIDER_UNAVAILABLE"):
            asyncio.run(run)
        create_backup.assert_not_called()
    assert primary.bind_tools.return_value.ainvoke.await_count == 2
