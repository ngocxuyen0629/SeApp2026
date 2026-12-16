"""Reading a structured answer from a chat model that was asked to call one tool."""

import json


def decode_tool_containers(value, schema: dict, *, definitions=None):
    """Decode JSON-encoded tool containers while leaving validation to the caller."""
    if definitions is None:
        definitions = schema.get("$defs", {})
    ref = schema.get("$ref", "")
    if ref.startswith("#/$defs/"):
        schema = definitions.get(ref.removeprefix("#/$defs/"), schema)
    expected = schema.get("type")
    types = expected if isinstance(expected, list) else [expected]
    if isinstance(value, str) and value.lstrip().startswith(("{", "[")):
        try:
            decoded = json.loads(value)
        except ValueError:
            pass
        else:
            if (isinstance(decoded, dict) and "object" in types) or (isinstance(decoded, list) and "array" in types):
                value = decoded
    if isinstance(value, dict) and "object" in types:
        for key, field in schema.get("properties", {}).items():
            if key in value:
                value[key] = decode_tool_containers(value[key], field, definitions=definitions)
    if isinstance(value, list) and "array" in types and "items" in schema:
        return [decode_tool_containers(item, schema["items"], definitions=definitions) for item in value]
    return value


def json_object_from_text(content: object) -> dict | None:
    """The JSON object a model wrote as plain text (optionally in a ``` fence), or None."""
    if isinstance(content, list):
        content = "".join(
            part.get("text", "") if isinstance(part, dict) else str(part) for part in content
        )
    if not isinstance(content, str):
        return None
    text = content.strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[1] if "\n" in text else ""
        text = text.rsplit("```", 1)[0].strip()
    try:
        value = json.loads(text)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def tool_arguments(message, name: str | None = None) -> dict | None:
    """The arguments of the requested tool call, or None when the model gave none.

    Some gateway models ignore a forced tool_choice on large schemas and write the same JSON object as text; that
    object is accepted only when there is no tool call at all. Callers still validate it against their schema.
    """
    calls = [c for c in (getattr(message, "tool_calls", None) or [])
             if name is None or c.get("name", name) == name]
    if len(calls) == 1 and isinstance(calls[0].get("args"), dict):
        return calls[0]["args"]
    if calls or getattr(message, "tool_calls", None):
        return None  # several or mismatched calls are not something to guess around
    return json_object_from_text(getattr(message, "content", None))
