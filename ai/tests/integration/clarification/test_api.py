from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.clarification import mount


def _client(monkeypatch, tmp_path) -> TestClient:
    monkeypatch.setenv("CLARIFICATION_OFFLINE", "true")
    monkeypatch.setenv("CLARIFICATION_SERVICE_KEY", "test-key")
    monkeypatch.setenv("CLARIFICATION_DATA_DIR", str(tmp_path))
    app = FastAPI()
    mount(app, env_file=None)
    return TestClient(app)


def test_clarification_is_mounted_in_the_ai_app(monkeypatch, tmp_path):
    client = _client(monkeypatch, tmp_path)

    assert client.get("/health/clarification").json() == {
        "status": "ok",
        "module": "clarification",
        "offline": True,
    }

    base = f"/api/v1/clarification/projects/{uuid4()}/sessions"
    assert client.post(base, json={"sessionId": str(uuid4()), "originalIdea": "x"}).status_code == 401

    created = client.post(
        base,
        headers={"X-Service-Key": "test-key"},
        json={"sessionId": str(uuid4()), "originalIdea": "domain=education; topic=AI tutoring"},
    )
    assert created.status_code == 201
    assert created.json()["offline"] is True
