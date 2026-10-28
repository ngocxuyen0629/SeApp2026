"""Environment-driven settings of the AI service."""
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    anthropic_api_key: str = ""
    llm_model: str = "claude-sonnet-5-5"
    llm_max_tokens: int = 4096
    llm_timeout_seconds: float = 90
    openalex_base_url: str = "https://api.openalex.org"
    openalex_mailto: str = ""
    # Full texts up to single_pass_chars go in one call; longer ones are split into chunks of ~chunk_chars
    # (at most max_chunks, the rest of a very long paper is dropped) and merged.
    single_pass_chars: int = 60000
    chunk_chars: int = 40000
    max_chunks: int = 5


settings = Settings()
