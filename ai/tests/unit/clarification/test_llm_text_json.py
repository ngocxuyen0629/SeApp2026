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
