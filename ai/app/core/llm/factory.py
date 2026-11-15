"""Creates LangChain chat models for the single configured LLM gateway."""

from ..config import Settings, settings


def create_chat_model(
    *,
    max_tokens: int | None = None,
    config: Settings = settings,
    base_url: str | None = None,
    api_key: str | None = None,
    model: str | None = None,
    timeout: float | None = None,
    http_async_client=None,
):
    """Return a non-retrying ChatOpenAI client backed by the configured gateway.

    Imports are local so offline clarification tests do not require a live LLM
    integration. All production LLM calls still go through LangChain.

    Without ``http_async_client`` LangChain shares one cached httpx client per (base_url, timeout) across the
    process. A caller that runs its own short-lived event loop must pass (and close) its own client: the shared
    one would keep connections bound to that loop and break every later caller with "Event loop is closed".
    """
    from langchain_openai import ChatOpenAI

    base_url = base_url or config.llm_base_url
    api_key = api_key or (config.llm_api_key.get_secret_value() if config.llm_api_key else None)
    model = model or config.llm_model
    timeout = timeout or config.llm_timeout_seconds
    if not base_url:
        raise ValueError("LLM_BASE_URL is required for live LLM operations")
    if not api_key:
        raise ValueError("LLM_API_KEY is required for live LLM operations")
    extra = {"http_async_client": http_async_client} if http_async_client is not None else {}
    return ChatOpenAI(
        base_url=base_url,
        api_key=api_key,
        model=model,
        timeout=timeout,
        max_retries=0,
        max_tokens=max_tokens or config.llm_max_tokens,
        **extra,
    )
