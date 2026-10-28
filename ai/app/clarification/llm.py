"""One attempt per adapter method; the application owns all retries."""

import asyncio
import json
import random
from collections.abc import Awaitable, Callable
from typing import Protocol, TypeVar
from urllib.parse import urlparse

from .models import Analysis, Composition, LlmContext, QuestionTarget

T = TypeVar("T")


class PermanentLlmError(ValueError):
    pass


def generation_schema(model, *, suggestion_count=None, allow_question=True):
    """Keep array bounds local: nested bounded arrays exceed Gemini's schema compiler."""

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


def validate_analysis(raw: object, context: LlmContext) -> Analysis:
    from .rules import apply_analysis

    if not isinstance(raw, dict) or not set(Analysis.model_fields).issubset(raw):
        raise ValueError("Analysis must contain every schema field")
    analysis = Analysis.model_validate(raw)
    apply_analysis(context.profile, analysis, list(context.source_index.values()))
    return analysis


def validate_composition(
    raw: object, target: QuestionTarget | None, *, suggestion_count: int | None = None
) -> Composition:
    if not isinstance(raw, dict) or not set(Composition.model_fields).issubset(raw):
        raise ValueError("Composition must contain every schema field")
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


class GeminiLlmClient:
    def __init__(self, settings, *, _test_base_url=None):
        from langchain_google_genai import ChatGoogleGenerativeAI

        args = {"base_url": settings.base_url} if settings.base_url else {}
        if _test_base_url:
            if urlparse(_test_base_url).hostname not in {"127.0.0.1", "localhost", "::1"}:
                raise ValueError("Test endpoint must be loopback")
            args = {"base_url": _test_base_url, "client_args": {"trust_env": False}}
        elif settings.base_url and urlparse(settings.base_url).hostname in {
            "127.0.0.1",
            "localhost",
            "::1",
        }:
            args["client_args"] = {"trust_env": False}
        self.settings = settings
        self.model = ChatGoogleGenerativeAI(
            model=settings.model,
            google_api_key=settings.require_api_key(),
            vertexai=False,
            max_retries=0,
            timeout=settings.timeout_seconds,
            include_thoughts=False,
            **args,
        )
        # Bind at the chat-model boundary: include_raw's RunnableParallel discards
        # invocation kwargs, including the token budget and SDK retry override.
        self.analyzer = self.model.bind(
            response_mime_type="application/json",
            response_json_schema=generation_schema(Analysis),
            max_output_tokens=settings.analyze_output_tokens,
            http_options={"retry_options": {"attempts": 1}},
        )
        self.composer = self.model.bind(
            response_mime_type="application/json",
            response_json_schema=generation_schema(Composition),
            max_output_tokens=settings.compose_output_tokens,
            http_options={"retry_options": {"attempts": 1}},
        )
        self.last_usage = {}
        self.last_error_info = {}

    async def _invoke(self, runnable, context, target=None):
        from langchain_core.messages import HumanMessage, SystemMessage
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
            runnable = runnable.bind(
                response_json_schema=generation_schema(
                    Composition,
                    suggestion_count=prompt_data.get("suggestion_count"),
                    allow_question=target is not None,
                )
            )
        # The schema is already supplied through response_json_schema. Keep all
        # profile/messages/sources, but don't pay to send the same schema twice.
        prompt_data.pop("schema", None)
        payload = json.dumps(prompt_data, ensure_ascii=False, separators=(",", ":")) + suffix
        try:
            with tracing_context(enabled=False):
                async with asyncio.timeout(self.settings.timeout_seconds):
                    raw = await runnable.ainvoke(
                        [SystemMessage(context.system_prompt), HumanMessage(payload)],
                    )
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
                    f"Gemini rejected request (HTTP {status}); check key/model/config"
                ) from None
            transient = ConnectionError(f"Gemini transport failed ({status or provider_type})")
            retry_after = response.headers.get("retry-after") if response is not None else None
            if retry_after:
                try:
                    transient.retry_after = float(retry_after)
                except ValueError:
                    raise PermanentLlmError("Invalid Retry-After; retry manually") from None
            raise transient from None
        self.last_usage = dict(raw.usage_metadata or {})
        finish = str(raw.response_metadata.get("finish_reason", "STOP"))
        if any(reason in finish for reason in ["SAFETY", "BLOCKLIST", "PROHIBITED", "RECITATION"]):
            raise PermanentLlmError("Gemini refused this request")
        if "MAX_TOKENS" in finish:
            raise ValueError("Gemini output was truncated")
        content = raw.content
        if isinstance(content, list):
            content = "".join(
                part.get("text", "")
                for part in content
                if isinstance(part, dict) and not part.get("thought")
            )
        if not content:
            raise PermanentLlmError("Gemini returned no usable content")
        try:
            data = json.loads(content)
        except (json.JSONDecodeError, TypeError):
            raise ValueError("Gemini output is not a complete JSON document") from None
        if context.phase == "analyze":
            return validate_analysis(data, context)
        return validate_composition(
            data, target, suggestion_count=prompt_data.get("suggestion_count")
        )

    async def analyze(self, context):
        return await self._invoke(self.analyzer, context)

    async def compose(self, context, target):
        return await self._invoke(self.composer, context, target)

    async def aclose(self):
        await self.model.aclose()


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
