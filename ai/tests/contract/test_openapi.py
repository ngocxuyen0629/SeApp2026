"""Public HTTP routes must remain stable while packages are reorganized."""

from app.main import app


def test_openapi_paths_and_methods_are_unchanged():
    paths = {
        path: sorted(operation.lower() for operation in item if operation in {"get", "post"})
        for path, item in app.openapi()["paths"].items()
    }
    assert paths == {
        "/health": ["get"],
        "/health/clarification": ["get"],
        "/api/v1/papers/search": ["get"],
        "/api/v1/papers/benchmark-search": ["post"],
        "/api/v1/papers/benchmark-options": ["post"],
        "/api/v1/papers/benchmark-upload": ["post"],
        "/api/v1/papers/benchmark-suggestions": ["post"],
        "/api/v1/papers/profile-benchmark-suggestions": ["post"],
        "/api/v1/papers/citation-graph": ["post"],
        "/api/v1/papers/{provider}/{external_id}": ["get"],
        "/api/v1/search": ["get"],
        "/api/v1/papers/analyze": ["post"],
        "/api/v1/papers/compare/code-mode": ["post"],
        "/api/v1/verification/gaps/verify": ["post"],
        "/api/v1/gaps/generate": ["post"],
        "/api/v1/gaps/readiness": ["get"],
        "/api/v1/clarification/projects/{project_id}/sessions": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/plan": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/report": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/report/stream": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/paper-summary/stream": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/sources": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}": ["get"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/turns": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/turns/stream": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/actions": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/retry": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/retry/stream": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/messages": ["get"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/profiles": ["get"],
    }
