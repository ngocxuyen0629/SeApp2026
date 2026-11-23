"""One attempt per adapter method; the application owns all retries."""

import asyncio
import json
import random
from collections.abc import Awaitable, Callable
from typing import Protocol, TypeVar
from urllib.parse import urlparse

import httpx
from langchain_core.messages import HumanMessage, SystemMessage
from pydantic_core import from_json

from ..core.llm.factory import create_chat_model
from .models import Analysis, Composition, LlmContext, QuestionTarget

T = TypeVar("T")


class PermanentLlmError(ValueError):
    pass


class LlmOutputError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def generation_schema(model, *, suggestion_count=None, allow_question=True):
    """Keep array bounds local so the gateway tool schema stays broadly compatible."""

    def simplify(value):
        if isinstance(value, dict):
            return {
                key: simplify(item)
                for key, item in value.items()
                if key not in {"minItems", "maxItems"}
            }
        if isinstance(value, list):
            return [simplify(item) for item in value]
        return value

    schema = simplify(model.model_json_schema())
    if model is Composition:
        # One shallow bound prevents adding the UI's fourth "unknown" choice.
        schema["properties"]["options"]["maxItems"] = 3
        if suggestion_count is not None:
            schema["properties"]["options"].update(
                minItems=suggestion_count, maxItems=suggestion_count
            )
            schema["properties"]["question"] = {"type": "null"}
            schema["properties"]["search_keywords"] = {
                "type": "object",
                "additionalProperties": False,
                "required": ["core_terms", "synonyms", "optional_terms"],
                "properties": {
                    name: {"type": "array", "items": {"type": "string"}, "maxItems": 0}
                    for name in ("core_terms", "synonyms", "optional_terms")
                },
            }
        elif not allow_question:
            schema["properties"]["question"] = {"type": "null"}
            schema["properties"]["options"]["maxItems"] = 0
    schema["required"] = list(model.model_fields)
    return schema


def _json_from_text(content: object) -> dict | None:
    """Parses a JSON object from a text reply, tolerating a markdown code fence."""
    if isinstance(content, list):
        content = "".join(part.get("text", "") if isinstance(part, dict) else str(part) for part in content)
    if not isinstance(content, str):
        return None
    text = content.strip()
    if text.startswith("```"):
        text = text.partition("\n")[2].rsplit("```", 1)[0].strip()
    try:
        value = json.loads(text)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def preview_text(source: str, phase: str) -> str:
    """Project only user-facing strings from incomplete tool arguments."""
    source = source.lstrip()
    if source.startswith("```"):
        source = source.partition("\n")[2]
    try:
        data = from_json(source, allow_partial="trailing-strings")
    except ValueError:
        return ""
    if not isinstance(data, dict):
        return ""
    if phase == "compose":
        question = data.get("question")
        return question if isinstance(question, str) else ""
    if data.get("acts") != ["ASK_EXPLANATION"]:
        return ""
    explanations = data.get("explanations")
    return "\n\n".join(text for text in explanations if isinstance(text, str)) if isinstance(explanations, list) else ""


def validate_analysis(raw: object, context: LlmContext) -> Analysis:
    from .rules import apply_analysis

    if not isinstance(raw, dict) or not set(Analysis.model_fields).issubset(raw):
        raise LlmOutputError("SCHEMA", "Analysis must contain every schema field")
    if isinstance(raw["patches"], list):
        patches = []
        for patch in raw["patches"]:
            if isinstance(patch, dict):
                value = patch.get("value")
                if patch.get("field") == "constraints" and isinstance(value, dict):
                    patch = {**patch, "value": [value]}
                elif patch.get("field") != "constraints" and isinstance(value, list) and len(value) == 1:
                    patch = {**patch, "value": value[0]}
            patches.append(patch)
        raw = {**raw, "patches": patches}
    analysis = Analysis.model_validate(raw)
    try:
        apply_analysis(context.profile, analysis, list(context.source_index.values()))
    except ValueError as error:
        raise LlmOutputError("PROFILE_PATCH", str(error)) from error
    return analysis


def validate_composition(
    raw: object, target: QuestionTarget | None, *, suggestion_count: int | None = None
) -> Composition:
    if not isinstance(raw, dict) or not set(Composition.model_fields).issubset(raw):
        raise LlmOutputError("SCHEMA", "Composition must contain every schema field")
    value = Composition.model_validate(raw)
    if suggestion_count is not None:
        if target is not None or value.question or len(value.options) != suggestion_count:
            raise ValueError("Suggestions require exactly the requested options and no question")
        if any(not option.strip() for option in value.options) or len(set(value.options)) != len(
            value.options
        ):
            raise ValueError("Suggestions must be nonempty and distinct")
        if any(value.search_keywords.model_dump().values()):
            raise ValueError("Suggestion mode cannot generate search keywords")
    elif target is None and (value.question or value.options):
        raise ValueError("No question/options allowed without an engine target")
    return value


class GatewayLlmClient:
    def __init__(self, settings, *, http_client=None, http_async_client=None,
                 event_loop=None, on_event=None, _test_base_url=None):
        if _test_base_url:
            if urlparse(_test_base_url).hostname not in {"127.0.0.1", "localhost", "::1"}:
                raise ValueError("Test endpoint must be loopback")
        self.settings = settings
        self.owns_http_clients = http_client is None and http_async_client is None
        self.http_client = http_client if http_client is not None else httpx.Client()
        self.http_async_client = http_async_client if http_async_client is not None else httpx.AsyncClient()
        self.event_loop = event_loop
        self.on_event = on_event
        self.model = create_chat_model(
            base_url=_test_base_url or settings.base_url,
            api_key=settings.require_api_key(),
            model=settings.model,
            timeout=settings.timeout_seconds,
            max_tokens=settings.analyze_output_tokens,
            http_client=self.http_client,
            http_async_client=self.http_async_client,
        )
        self.last_usage = {}
        self.last_error_info = {}

    @staticmethod
    def _structured_tool(name, description, schema):
        return {
            "type": "function",
            "function": {"name": name, "description": description, "parameters": schema},
        }

    async def _stream(self, runnable, messages, phase):
        full, shown = None, ""
        async for chunk in runnable.astream(messages):
            full = chunk if full is None else full + chunk
            calls = full.tool_call_chunks
            source = (calls[0].get("args") or "") if calls else full.content
            if isinstance(source, list):
                source = "".join(part if isinstance(part, str) else part.get("text", "") for part in source)
            text = preview_text(source, phase)
            if text != shown:
                if not text.startswith(shown):
                    self.on_event({"type": "reset"})
                    shown = ""
                if text:
                    self.on_event({"type": "text", "delta": text[len(shown):]})
                shown = text
        if full is None:
            raise ConnectionError("Model stream ended without output")
        return full

    async def _invoke(self, context, target=None):
        from langsmith import tracing_context

        self.last_usage = {}
        self.last_error_info = {}
        suffix = (
            "\nengine_target=" + (target.model_dump_json() if target else "null")
            if context.phase == "compose"
            else ""
        )
        # Keep the context builder's conservative budget (including schema).
        if len(context.payload) + len(suffix) + len(context.system_prompt) > 24000:
            raise PermanentLlmError("Mandatory context exceeds 24000 characters")
        prompt_data = json.loads(context.payload)
        if context.phase == "compose":
            output_tokens = self.settings.compose_output_tokens
            schema = generation_schema(
                Composition,
                suggestion_count=prompt_data.get("suggestion_count"),
                allow_question=target is not None,
            )
            tool = self._structured_tool("compose_clarification", "Return the next clarification reply.", schema)
        else:
            output_tokens = self.settings.analyze_output_tokens
            tool = self._structured_tool("analyze_clarification", "Analyze the clarification context.", generation_schema(Analysis))
        # The schema is already supplied through response_json_schema. Keep all
        # profile/messages/sources, but don't pay to send the same schema twice.
        prompt_data.pop("schema", None)
        payload = json.dumps(prompt_data, ensure_ascii=False, separators=(",", ":")) + suffix
        try:
            runnable = self.model.bind(max_tokens=output_tokens).bind_tools(
                [tool], tool_choice={"type": "function", "function": {"name": tool["function"]["name"]}}
            )
            streaming = self.on_event and (context.phase == "analyze" or target is not None)
            with tracing_context(enabled=False):
                async with asyncio.timeout(self.settings.timeout_seconds):
                    messages = [SystemMessage(context.system_prompt), HumanMessage(payload)]
                    invocation = (
                        self._stream(runnable, messages, context.phase)
                        if streaming
                        else runnable.ainvoke(messages)
                    )
                    # Request loops are short-lived; pooled sockets stay on the app's loop.
                    if self.event_loop is not None and self.event_loop is not asyncio.get_running_loop():
                        raw = await asyncio.wrap_future(
                            asyncio.run_coroutine_threadsafe(invocation, self.event_loop)
                        )
                    else:
                        raw = await invocation
        except asyncio.CancelledError:
            raise
        except TimeoutError:
            self.last_error_info = {"provider_error_type": "TimeoutError", "http_status": None}
            raise
        except Exception as error:
            # SDK status lives on the cause when integration reclassifies errors.
            cause = error
            status = None
            response = None
            visited = set()
            provider_type = type(error).__name__
            while cause is not None and id(cause) not in visited:
                visited.add(id(cause))
                code = getattr(cause, "code", None) or getattr(cause, "status_code", None)
                if isinstance(code, int) and 100 <= code <= 599:
                    status = code
                candidate_response = getattr(cause, "response", None)
                if candidate_response is not None:
                    response = candidate_response
                    status = getattr(response, "status_code", None) or status
                provider_type = type(cause).__name__
                cause = cause.__cause__ or cause.__context__
            self.last_error_info = {"provider_error_type": provider_type, "http_status": status}
            if status in {400, 401, 403, 404, 422}:
                raise PermanentLlmError(
                    f"LLM gateway rejected request (HTTP {status}); check key/model/config"
                ) from None
            transient = ConnectionError(f"LLM gateway transport failed ({status or provider_type})")
            retry_after = response.headers.get("retry-after") if response is not None else None
            if retry_after:
                try:
                    transient.retry_after = float(retry_after)
                except ValueError:
                    raise PermanentLlmError("Invalid Retry-After; retry manually") from None
            raise transient from None
        self.last_usage = dict(raw.usage_metadata or {})
        if streaming and not raw.response_metadata.get("finish_reason"):
            raise ValueError("Model stream ended without a finish reason")
        finish = str(raw.response_metadata.get("finish_reason", "stop")).lower()
        if finish in {"content_filter", "safety"}:
            raise PermanentLlmError("LLM gateway refused this request")
        if finish in {"length", "max_tokens"}:
            raise LlmOutputError("TRUNCATED", "LLM output was truncated")
        if streaming and raw.tool_call_chunks:
            calls = raw.tool_call_chunks
            if len(calls) != 1 or calls[0].get("name") != tool["function"]["name"]:
                raise ValueError("Unexpected clarification tool")
            try:
                data = json.loads(calls[0].get("args") or "")
            except ValueError:
                raise ValueError("Model returned incomplete tool arguments") from None
        elif raw.tool_calls:
            data = raw.tool_calls[0]["args"]
        else:
            # Some gateways ignore a forced tool_choice and answer with the JSON as plain text.
            data = _json_from_text(raw.content)
            if data is None:
                raise LlmOutputError("STRUCTURED_OUTPUT", "LLM did not return the required structured tool call")
        if context.phase == "analyze":
            return validate_analysis(data, context)
        return validate_composition(
            data, target, suggestion_count=prompt_data.get("suggestion_count")
        )

    async def analyze(self, context):
        return await self._invoke(context)

    async def compose(self, context, target):
        return await self._invoke(context, target)

    async def aclose(self):
        if self.owns_http_clients:
            await self.http_async_client.aclose()
            self.http_client.close()


class LlmClient(Protocol):
    async def analyze(self, context: LlmContext) -> Analysis: ...
    async def compose(self, context: LlmContext, target: QuestionTarget | None) -> Composition: ...


async def call_with_retry[T](
    operation: Callable[[], Awaitable[T]],
    *,
    record_attempt: Callable[[], None],
    attempts_remaining: int,
    timeout: float = 60,
    backoff: bool = True,
    on_error: Callable[[Exception], None] | None = None,
) -> T:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    for index in range(min(2, attempts_remaining)):
        if loop.time() >= deadline:
            raise TimeoutError("Model phase exceeded its time budget")
        # Persistence failure must never enter the provider retry handler.
        record_attempt()
        try:
            async with asyncio.timeout_at(deadline):
                return await operation()
        except PermanentLlmError as error:
            if on_error:
                on_error(error)
            raise
        except (ValueError, TimeoutError, ConnectionError, OSError) as error:
            if on_error:
                on_error(error)
            retry_after = getattr(error, "retry_after", None)
            if retry_after is not None and retry_after > 5:
                raise PermanentLlmError(
                    "Retry-After exceeds five seconds; retry manually"
                ) from error
            if (
                isinstance(error, TimeoutError)
                or index + 1 >= min(2, attempts_remaining)
                or loop.time() >= deadline
            ):
                raise
            if backoff:
                await asyncio.sleep(
                    min(
                        retry_after if retry_after is not None else random.uniform(0.5, 2),
                        max(0, deadline - loop.time()),
                    )
                )
    raise ValueError("Attempt budget exhausted; use /retry or /cancel")
