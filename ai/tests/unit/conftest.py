import pytest

from app.core.config import settings


@pytest.fixture(autouse=True)
def disable_live_nvidia_fallback(monkeypatch):
    monkeypatch.setattr(settings, "nvidia_api_key", None)
