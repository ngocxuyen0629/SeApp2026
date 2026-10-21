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

    def setting(name):
        return (os.environ.get(name, values.get(name)) or "").strip()

    key = setting("GEMINI_API_KEY")
    compose = setting("GEMINI_COMPOSE_QUESTIONS").lower() or "false"
    if compose not in {"true", "false"}:
        raise ValueError("GEMINI_COMPOSE_QUESTIONS must be true or false")
    timeout = setting("GEMINI_TIMEOUT_SECONDS") or str(
        Settings.model_fields["timeout_seconds"].default
    )
    if not timeout.isascii() or not timeout.isdecimal() or int(timeout) < 1:
        raise ValueError("GEMINI_TIMEOUT_SECONDS phải là số nguyên dương")
    return Settings(
        api_key=SecretStr(key) if key else None,
        model=setting("GEMINI_MODEL") or Settings.model_fields["model"].default,
        base_url=setting("GEMINI_BASE_URL") or None,
        compose_questions=compose == "true",
        timeout_seconds=int(timeout),
    )
