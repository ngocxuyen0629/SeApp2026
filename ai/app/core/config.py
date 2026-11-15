"""Environment-driven settings of the AI service."""
from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), extra="ignore")

    llm_base_url: str = ""
    llm_api_key: SecretStr | None = None
    llm_model: str = "gpt-6-luna"
    llm_max_tokens: int = 4096
    llm_timeout_seconds: float = 90
    m5_llm_timeout_seconds: float = 60
    m5_graph_timeout_seconds: float = 270
    # Gap verification (M6) graph; stays below the backend's seapp.ai.gap-timeout-seconds (300).
    verification_timeout_seconds: float = 270
    m5_llm_max_tokens: int = 8192
    m5_prompt_version: str = "m5-gap-v2"
    m5_llm_model: str | None = None
    m5_max_concurrent_runs: int = 2
    openalex_base_url: str = "https://api.openalex.org"
    openalex_mailto: str = ""
    # Full texts up to single_pass_chars go in one call; longer ones are split into chunks of ~chunk_chars
    # (at most max_chunks, the rest of a very long paper is dropped) and merged.
    single_pass_chars: int = 60000
    chunk_chars: int = 40000
    max_chunks: int = 5
    # Time budget of one paper analysis. The backend's read timeout (seapp.ai.analysis-timeout-seconds)
    # must stay above fulltext_fetch + fulltext_analysis + llm_timeout (the abstract fallback).
    fulltext_fetch_timeout_seconds: float = 40
    fulltext_analysis_timeout_seconds: float = 150


settings = Settings()
