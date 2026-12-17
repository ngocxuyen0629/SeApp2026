"""Read local dotenv configuration without mutating the process environment."""

import os
from pathlib import Path

from dotenv import dotenv_values
from pydantic import SecretStr

from .models import Settings


def load_settings(*, offline: bool, env_file: Path | None = Path(".env")) -> Settings:
    if offline:
        return Settings(offline=True, label="FAKE — offline")
    values = (
        dotenv_values(env_file, encoding="utf-8-sig", interpolate=False)
        if env_file is not None
        else {}
    )

    def setting(name, default=""):
        return (os.environ.get(name, values.get(name, default)) or "").strip()

    key = setting("LLM_API_KEY")
    compose = setting("CLARIFICATION_COMPOSE_QUESTIONS").lower() or "false"
    if compose not in {"true", "false"}:
        raise ValueError("CLARIFICATION_COMPOSE_QUESTIONS must be true or false")
    web_search = setting("CLARIFICATION_WEB_SEARCH_ENABLED").lower() or "false"
    if web_search not in {"true", "false"}:
        raise ValueError("CLARIFICATION_WEB_SEARCH_ENABLED must be true or false")
    web_key = setting("TAVILY_API_KEY")
    timeout = setting("CLARIFICATION_TIMEOUT_SECONDS") or str(
        Settings.model_fields["timeout_seconds"].default
    )
    if not timeout.isascii() or not timeout.isdecimal() or int(timeout) < 1:
        raise ValueError("CLARIFICATION_TIMEOUT_SECONDS must be a positive integer")
    return Settings(
        api_key=SecretStr(key) if key else None,
        model=setting("LLM_MODEL") or Settings.model_fields["model"].default,
        m2_model=setting("M2_LLM_MODEL", "cx/gpt-6.1-terra") or None,
        base_url=setting("LLM_BASE_URL") or None,
        compose_questions=compose == "true",
        web_search_enabled=web_search == "true",
        web_request_budget=setting("CLARIFICATION_WEB_REQUEST_BUDGET", "8"),
        web_search_api_key=SecretStr(web_key) if web_key else None,
        timeout_seconds=int(timeout),
    )
