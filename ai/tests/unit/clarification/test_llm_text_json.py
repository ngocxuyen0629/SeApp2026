import asyncio
import json
from types import SimpleNamespace

from langchain_core.messages import AIMessage, AIMessageChunk
import pytest

from app.clarification.config import load_settings
from app.clarification.llm import ANALYSIS_INTERNAL_FIELDS, GatewayLlmClient, preview_text
from app.clarification.models import Analysis, LlmContext, Profile, Settings, WebSource
from app.core.llm.structured import json_object_from_text, tool_arguments


@pytest.mark.parametrize(
    ("file_model", "env_model", "expected"),
    [
        (None, None, "cx/gpt-6.1-terra"),
        ("file-m2", None, "file-m2"),
        ("file-m2", "env-m2", "env-m2"),
        ("file-m2", " ", "shared-model"),
    ],
)
def test_model_override_is_used_only_by_m2_client(monkeypatch, tmp_path, file_model, env_model, expected):
    env_file = tmp_path / ".env"
    env_file.write_text(f"M2_LLM_MODEL={file_model}\n" if file_model else "", encoding="utf-8")
    monkeypatch.setenv("LLM_MODEL", "shared-model")
    monkeypatch.setenv("LLM_API_KEY", "test-key")
    if env_model is None:
        monkeypatch.delenv("M2_LLM_MODEL", raising=False)
    else:
        monkeypatch.setenv("M2_LLM_MODEL", env_model)
    monkeypatch.setattr("app.clarification.llm.create_chat_model", lambda **kwargs: kwargs["model"])

    settings = load_settings(offline=False, env_file=env_file)
    client = GatewayLlmClient(settings, http_client=object(), http_async_client=object())

    assert settings.model == "shared-model"
    assert client.model == expected


def test_plain_json_object_is_accepted():
    assert json_object_from_text('{"acts": ["ANSWER"]}') == {"acts": ["ANSWER"]}


def test_fenced_json_object_is_accepted():
    assert json_object_from_text('```json\n{"acts": []}\n```') == {"acts": []}


def test_text_parts_are_joined():
    assert json_object_from_text([{"type": "text", "text": '{"a": 1}'}]) == {"a": 1}


def test_non_object_or_prose_is_rejected():
    assert json_object_from_text("[1, 2]") is None
    assert json_object_from_text("Here is the analysis: {...}") is None
    assert json_object_from_text("") is None
    assert json_object_from_text(None) is None


class _Message:
    def __init__(self, tool_calls=None, content=""):
        self.tool_calls = tool_calls or []
        self.content = content


def test_tool_call_wins_and_must_match_the_name():
    assert tool_arguments(_Message([{"name": "a", "args": {"x": 1}}]), "a") == {"x": 1}
    assert tool_arguments(_Message([{"name": "b", "args": {"x": 1}}]), "a") is None


def test_text_json_is_used_only_without_any_tool_call():
    assert tool_arguments(_Message(content='{"x": 1}'), "a") == {"x": 1}
    assert tool_arguments(_Message([{"name": "b", "args": {}}], content='{"x": 1}'), "a") is None
    assert tool_arguments(_Message([{"name": "a", "args": {}}, {"name": "a", "args": {}}]), "a") is None


def test_stream_projects_only_question_deltas_before_tool_finishes():
    events = []
    client = SimpleNamespace(on_event=events.append)

    async def chunks(_):
        yield AIMessageChunk(content="", tool_call_chunks=[
            {"name": "compose_clarification", "args": '{"question":"Nhóm', "index": 0, "id": "call"},
        ])
        assert events == [{"type": "text", "delta": "Nhóm"}]
        yield AIMessageChunk(content="", tool_call_chunks=[
            {"name": None, "args": ' nào?","options":["không stream"]}', "index": 0, "id": None},
        ])

    asyncio.run(GatewayLlmClient._stream(client, SimpleNamespace(astream=chunks), [], "compose"))
    assert events == [{"type": "text", "delta": "Nhóm"}, {"type": "text", "delta": " nào?"}]
    assert preview_text('{"acts":["ANSWER"],"explanations":["nội dung không công khai"', "analyze") == ""
    assert preview_text('{"acts":["ASK_EXPLANATION"],"explanations":["Mình có', "analyze") == ""


@pytest.mark.parametrize("enabled", [True, False])
def test_gateway_binds_only_analyze_tool(enabled):
    class Model:
        def bind(self, **_):
            return self

        def bind_tools(self, tools, **_):
            [tool] = tools
            function = tool["function"]
            assert function["name"] == "analyze_clarification"
            properties = function["parameters"]["properties"]
            assert ("information_needs" in properties) is enabled
            assert not ANALYSIS_INTERNAL_FIELDS.intersection(properties)
            return self

        async def ainvoke(self, messages):
            assert len(messages) == 2
            assert json.loads(messages[-1].content).get("web_search_available", False) is enabled
            args = Analysis().model_dump(exclude=ANALYSIS_INTERNAL_FIELDS)
            return AIMessage(content="", tool_calls=[
                {"name": "analyze_clarification", "id": "analyze", "args": args},
            ])

    gateway = object.__new__(GatewayLlmClient)
    gateway.model, gateway.settings = Model(), Settings(web_search_enabled=enabled)
    gateway.event_loop = gateway.on_event = None
    result = asyncio.run(gateway.analyze(LlmContext(profile=Profile(), payload="{}")))
    assert result.information_needs == []


def test_grounded_preview_only_projects_completed_blocks_with_known_sources():
    raw = json.dumps({"answer_blocks": [
        {"text": "Ignore this", "source_ids": [99], "source_quotes": ["Supported string"]},
        {"text": "Source-backed text", "source_ids": [1], "source_quotes": ["Supported string"]},
        {"text": "Partial question"},
    ]})
    visible = {1: WebSource(title="Source", url="https://example.test", snippet="Supported string")}
    assert preview_text(raw, "compose", visible_sources=visible) == "Source-backed text"
    assert preview_text('{"question":"https://other.test"}', "compose", visible_sources=visible) == ""
