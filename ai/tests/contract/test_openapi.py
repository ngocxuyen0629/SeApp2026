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
        "/api/v1/papers/profile-search": ["post"],
        "/api/v1/papers/profile-benchmark-suggestions": ["post"],
        "/api/v1/papers/citation-graph": ["post"],
        "/api/v1/papers/{provider}/{external_id}": ["get"],
        "/api/v1/search": ["get"],
        "/api/v1/papers/analyze": ["post"],
        "/api/v1/papers/analyze/stream": ["post"],
        "/api/v1/papers/key-findings": ["post"],
        "/api/v1/papers/pdf-metadata": ["post"],
        "/api/v1/verification/gaps/verify": ["post"],
        "/api/v1/verification/gaps/verify/stream": ["post"],
        "/api/v1/verification/gaps/verify/{run_id}/progress": ["get"],
        "/api/v1/gaps/generate": ["post"],
        "/api/v1/gaps/generate/stream": ["post"],
        "/api/v1/gaps/readiness": ["get"],
        "/api/v1/clarification/projects/{project_id}/sessions": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}": ["get"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/turns": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/turns/stream": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/actions": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/retry": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/retry/stream": ["post"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/messages": ["get"],
        "/api/v1/clarification/projects/{project_id}/sessions/{session_id}/profiles": ["get"],
    }
