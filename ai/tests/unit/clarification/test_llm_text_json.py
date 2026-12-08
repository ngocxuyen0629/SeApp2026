import asyncio
import json
from types import SimpleNamespace

from langchain_core.messages import AIMessage, AIMessageChunk, ToolMessage
import pytest

from app.clarification.config import load_settings
from app.clarification.llm import GatewayLlmClient, preview_text
from app.clarification.models import Analysis, LlmContext, Profile, Settings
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
    assert preview_text('{"acts":["ASK_EXPLANATION"],"explanations":["Mình có', "analyze") == "Mình có"


@pytest.mark.parametrize("status", ["found", "rate_limited"])
def test_gateway_exchanges_native_web_search_and_tool_message(status):
    inputs = []
    args = Analysis().model_dump(exclude={"web_call_id", "web_lookup", "web_refinement"})
    args.update(clarification_focus={"field": "context", "question": "Bạn muốn chọn nhóm nào?"}, lookup={
        "term": "Humanity's First Exam", "public_disambiguators": [], "question_dependency": "Task groups",
    })
    call = {"name": "web_search", "id": "call-search", "args": args}
    result = {"status": status, "sources": []}

    class Model:
        def bind(self, **_):
            return self

        def bind_tools(self, tools, **options):
            self.names = [tool["function"]["name"] for tool in tools]
            return self

        async def ainvoke(self, messages):
            inputs.append((self.names, messages))
            if "analyze_clarification" in self.names:
                return AIMessage(content="", tool_calls=[call])
            return AIMessage(content="", tool_calls=[{
                "name": "refine_clarification", "id": "call-refine",
                "args": {"field": "context", "question": "Bạn có tài liệu mô tả các nhóm không?", "web_source_ids": []},
            }])

    gateway = object.__new__(GatewayLlmClient)
    gateway.model, gateway.settings = Model(), Settings(web_search_enabled=True)
    gateway.event_loop = gateway.on_event = None
    first = asyncio.run(gateway.analyze(LlmContext(profile=Profile(), payload="{}")))
    assert first.web_call_id == call["id"]
    asyncio.run(gateway.analyze(LlmContext(phase="refine", payload=json.dumps({
        "web_tool_exchanges": [[call, result]],
    }))))
    assert inputs[0][0] == ["analyze_clarification", "web_search"]
    assert inputs[1][0] == ["refine_clarification", "web_search"]
    assistant, tool = inputs[1][1][-2:]
    assert isinstance(assistant, AIMessage) and assistant.tool_calls[0]["id"] == call["id"]
    assert isinstance(tool, ToolMessage) and tool.tool_call_id == call["id"]
    assert json.loads(tool.content) == result
    assert tool.status == ("success" if status == "found" else "error")
