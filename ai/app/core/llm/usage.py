"""Token telemetry for one provider call. Never log prompt or response content."""
import json
import logging
from time import monotonic

from langchain_core.callbacks import BaseCallbackHandler

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)
if not logger.handlers:
    logger.addHandler(logging.StreamHandler())


def _get(obj, key):
    return obj.get(key) if isinstance(obj, dict) else getattr(obj, key, None)


def token_usage(message, raw=None):
    metadata = _get(message, "response_metadata")
    sources = (_get(message, "usage_metadata"), _get(metadata, "token_usage"),
               _get(metadata, "usage"), _get(message, "usage"), raw)

    def count(*keys):
        for source in sources:
            for key in keys:
                value = source
                for part in key.split("."):
                    value = _get(value, part)
                if type(value) is int and value >= 0:
                    return value
        return None  # An absent provider counter is not a measured zero.

    def cache(kind, detail, legacy):
        return count(legacy, f"input_token_details.{kind}", f"input_token_details.priority_{kind}",
                     f"input_token_details.flex_{kind}", f"prompt_tokens_details.{detail}",
                     f"input_tokens_details.{detail}")

    return {
        "input_tokens": count("input_tokens", "prompt_tokens"),
        "output_tokens": count("output_tokens", "completion_tokens"),
        "cache_read_input_tokens": cache("cache_read", "cached_tokens", "cache_read_input_tokens"),
        "cache_creation_input_tokens": cache("cache_creation", "cache_write_tokens", "cache_creation_input_tokens"),
    }


class UsageLogger(BaseCallbackHandler):
    """Correlate concurrent calls on a shared chat model by LangChain run ID."""
    run_inline = True

    def __init__(self, model):
        self.model = model
        self.pending = {}

    def on_chat_model_start(self, serialized, messages, *, run_id, invocation_params=None, metadata=None, **kwargs):
        params = invocation_params or {}
        tool = _get(_get(params.get("tool_choice"), "function"), "name")
        tools = params.get("tools") or []
        if not tool and len(tools) == 1:
            tool = _get(_get(tools[0], "function"), "name")
        node = (metadata or {}).get("langgraph_node")
        self.pending[run_id] = (monotonic(), node or tool or "chat", tool)

    def _finish(self, run_id, status, message=None, raw=None):
        info = self.pending.pop(run_id, None)
        if info is None:
            return
        start, node, tool = info
        logger.info(json.dumps({
            "event": "llm_usage", "callId": str(run_id), "model": self.model,
            "node": node, "tool": tool, "status": status,
            "elapsedMs": round((monotonic() - start) * 1000), **token_usage(message, raw),
        }))

    def on_llm_end(self, response, *, run_id, **kwargs):
        generations = response.generations
        message = getattr(generations[0][0], "message", None) if generations and generations[0] else None
        self._finish(run_id, "COMPLETED", message, _get(response.llm_output, "token_usage"))

    def on_llm_error(self, error, *, run_id, **kwargs):
        self._finish(run_id, "FAILED")
