"""Environment-driven settings of the AI service."""
from pathlib import Path

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), extra="ignore")

    llm_base_url: str = ""
    llm_api_key: SecretStr | None = None
    llm_model: str = "gpt-6-luna"
    nvidia_api_key: SecretStr | None = None
    nvidia_base_url: str = "https://integrate.api.nvidia.com/v1"
    nvidia_model: str = "nvidia/nemotron-3.5-super-vl-120b-a12b"
    m3_llm_model: str = "cx/gpt-6.1-terra"
    m3_benchmark_title_model: str = "cx/gpt-6-luna"
    m3_benchmark_origin_model: str = "clef-2"
    m4_llm_model: str = "cx/gpt-6.2-sol"
    m4_llm_http2: bool = True
    llm_responses_streaming: bool = True
    m4_prompt_cache_breakpoint: bool = True
    m4_key_findings_llm_model: str = "cx/gpt-6.1-terra"
    # Legacy compatibility; Key findings retries with the writer model.
    m4_key_findings_supplement_llm_model: str = "cx/gpt-6.2-sol"
    m4_arxiv_fallback: bool = False
    llm_max_tokens: int = 4096
    llm_timeout_seconds: float = 90
    m5_llm_timeout_seconds: float = 240
    m5_graph_timeout_seconds: float = 270
    m5_llm_max_tokens: int = 8192
    m5_prompt_version: str = "m5-gap-v4"
    m5_llm_model: str = "cx/gpt-6.1-terra"
    m5_extended_prompt_prefix: bool = True
    m5_brief_llm_model: str = ""
    m5_repair_llm_model: str = ""
    m5_normalize_evidence_links: bool = False
    m5_constrain_evidence_links: bool = True
    m5_max_concurrent_runs: int = 2
    m6_llm_model: str = "cx/gpt-6.1-terra"
    m6_clef_classification_enabled: bool = True
    m6_parallel_openalex_enabled: bool = False
    m6_direction_clef_enabled: bool = False
    openalex_base_url: str = "https://api.openalex.org"
    openalex_api_key: SecretStr | None = None
    openalex_gateway_concurrency: int = Field(default=1, ge=1, le=3)
    scholar_gateway_url: str = ""
    tavily_api_key: SecretStr | None = None
    cloudflare_account_id: str = ""
    cloudflare_api_token: SecretStr | None = None
    clarification_service_key: SecretStr | None = None
    fulltext_cache_path: Path | None = None
    workflow_checkpoint_dir: Path | None = None
    fulltext_cache_ttl_seconds: int = 7 * 24 * 60 * 60
    processed_papers_db_dsn: SecretStr | None = None
    pdf_docling_models_path: Path | None = None
    # Time budget of one paper analysis. The backend's read timeout (seapp.ai.analysis-timeout-seconds)
    # must stay above max(fulltext_fetch, 45s for uploaded PDF tables) + analysis + abstract fallback.
    fulltext_fetch_timeout_seconds: float = 40
    fulltext_analysis_timeout_seconds: float = 150


settings = Settings()
