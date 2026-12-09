"""Environment-driven settings of the AI service."""
from pathlib import Path

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), extra="ignore")

    llm_base_url: str = ""
    llm_api_key: SecretStr | None = None
    llm_model: str = "gpt-6-luna"
    m3_llm_model: str = "cx/gpt-6.1-terra"
    m4_llm_model: str = "cx/gpt-6.1-terra"
    m4_key_findings_llm_model: str = "cx/gpt-6.2-sol"
    m4_arxiv_fallback: bool = False
    llm_max_tokens: int = 4096
    llm_timeout_seconds: float = 90
    m5_llm_timeout_seconds: float = 240
    m5_graph_timeout_seconds: float = 270
    m5_llm_max_tokens: int = 8192
    m5_prompt_version: str = "m5-gap-v3"
    m5_llm_model: str = "cx/gpt-6.1-terra"
    m5_max_concurrent_runs: int = 2
    m6_llm_model: str = "cx/gpt-6.1-terra"
    openalex_base_url: str = "https://api.openalex.org"
    openalex_api_key: SecretStr | None = None
    scholar_gateway_url: str = ""
    tavily_api_key: SecretStr | None = None
    cloudflare_account_id: str = ""
    cloudflare_api_token: SecretStr | None = None
    clarification_service_key: SecretStr | None = None
    # Full texts up to single_pass_chars go in one call; longer ones are split into chunks of ~chunk_chars
    # (at most max_chunks, the rest of a very long paper is dropped) and merged.
    single_pass_chars: int = 60000
    chunk_chars: int = 40000
    max_chunks: int = 5
    fulltext_cache_path: Path | None = None
    fulltext_cache_ttl_seconds: int = 7 * 24 * 60 * 60
    processed_papers_db_dsn: SecretStr | None = None
    pdf_docling_models_path: Path | None = None
    # Time budget of one paper analysis. The backend's read timeout (seapp.ai.analysis-timeout-seconds)
    # must stay above max(fulltext_fetch, 45s for uploaded PDF tables) + analysis + abstract fallback.
    fulltext_fetch_timeout_seconds: float = 40
    fulltext_analysis_timeout_seconds: float = 150


settings = Settings()
