"""Creates LangChain chat models for the single configured LLM gateway."""

from ..config import Settings, settings


def use_responses_streaming(model: str, config: Settings = settings) -> bool:
    return model.startswith("cx/") and config.llm_responses_streaming


def create_chat_model(
    *,
    max_tokens: int | None = None,
    config: Settings = settings,
    base_url: str | None = None,
    api_key: str | None = None,
    model: str | None = None,
    timeout: float | None = None,
    http_client=None,
    http_async_client=None,
):
    """Return a non-retrying ChatOpenAI client backed by the configured gateway.

    Imports are local so offline clarification tests do not require a live LLM
    integration. All production LLM calls still go through LangChain.
    """
    from langchain_openai import ChatOpenAI
    from .usage import UsageLogger

    base_url = base_url or config.llm_base_url
    api_key = api_key or (config.llm_api_key.get_secret_value() if config.llm_api_key else None)
    model = model or config.llm_model
    timeout = timeout or config.llm_timeout_seconds
    if not base_url:
        raise ValueError("LLM_BASE_URL is required for live LLM operations")
    if not api_key:
        raise ValueError("LLM_API_KEY is required for live LLM operations")
    client_options = (
        {"http_client": http_client, "http_async_client": http_async_client}
        if http_client is not None or http_async_client is not None
        else {}
    )
    if use_responses_streaming(model, config):
        # 9Router preserves cache counters in response.completed. Keep existing message consumers.
        client_options.update(use_responses_api=True, streaming=True, store=False, output_version="v0")
    else:
        client_options.update(stream_usage=True)
    return ChatOpenAI(
        base_url=base_url,
        api_key=api_key,
        model=model,
        callbacks=[UsageLogger(model)],
        timeout=timeout,
        max_retries=0,
        max_tokens=max_tokens or config.llm_max_tokens,
        **client_options,
    )
