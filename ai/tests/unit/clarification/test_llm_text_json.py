import asyncio
from types import SimpleNamespace

from langchain_core.messages import AIMessageChunk

from app.clarification.llm import GatewayLlmClient, preview_text
from app.core.llm.structured import json_object_from_text, tool_arguments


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
