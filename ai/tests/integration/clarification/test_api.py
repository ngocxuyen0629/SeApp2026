import json
from uuid import uuid4

import pytest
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


@pytest.mark.parametrize("compose_available", [True, False])
def test_english_opening_and_short_followup_use_english(monkeypatch, tmp_path, compose_available):
    from unittest.mock import AsyncMock

    from app.clarification.offline import OfflineLlmClient

    original_analyze = OfflineLlmClient.analyze
    analyzed = []

    async def analyze(client, context):
        assert "Identify the language" in context.system_prompt
        analyzed.append(context.messages[-1].text)
        analysis = await original_analyze(client, context)
        return analysis.model_dump() | {"reply_language": "en"}

    monkeypatch.setattr(OfflineLlmClient, "analyze", analyze)
    question = r"What should we evaluate using $F_1 = \frac{2PR}{P+R}$?"
    compose = AsyncMock(
        return_value={
            "question": question,
            "options": ["Feedback quality", "Learning outcomes"],
        },
        side_effect=None if compose_available else ValueError("Unavailable"),
    )
    monkeypatch.setattr(OfflineLlmClient, "compose", compose)
    headers = {"X-Service-Key": "test-key"}
    base = f"/api/v1/clarification/projects/{uuid4()}/sessions"
    session_id = str(uuid4())
    url = f"{base}/{session_id}"
    with _client(monkeypatch, tmp_path) as client:
        created = client.post(base, headers=headers, json={
            "sessionId": session_id, "originalIdea": "Ý tưởng nghiên cứu",
        })
        assert created.status_code == 201
        revision = created.json()["revision"]
        opening = (
            "Does AI tutoring improve retention in Hà Nội? "
            "domain=education; topic=programming feedback; phenomenon_or_intervention=AI tutoring"
        )
        for text in (opening, "OK"):
            response = client.post(f"{url}/turns", headers=headers, json={
                "clientTurnId": str(uuid4()), "expectedRevision": revision, "text": text,
            })
            assert response.status_code == 200
            result = response.json()
            assert "**Suggestions to consider:**\n\n1. " in result["displayText"]
            assert "Gợi ý" not in result["displayText"]
            if text == "OK":
                assert "Choose one of the suggestions" in result["displayText"]
                assert '“AI tutoring”' in result["displayText"]
            else:
                assert result["pendingQuestion"]["reason"] == "EXPLORE"
                if compose_available:
                    assert question + "\n\n**Suggestions to consider:**" in result["displayText"]
                else:
                    assert '“AI tutoring”' in result["displayText"]
            assert "English" in compose.await_args.args[0].system_prompt
            revision = result["revision"]
        messages = client.get(f"{url}/messages", headers=headers).json()["items"]
        assert messages[-1]["text"] == result["displayText"]
        if compose_available:
            assert any(question in message["text"] for message in messages)
        assert analyzed == [opening]


@pytest.mark.parametrize(("field", "reason"), [
    ("domain", "UNCERTAIN"),
    ("target", "REFINE"),
    ("target", "EXPLORE"),
])
def test_vietnamese_fallback_suggestions_are_a_separate_markdown_block(field, reason):
    from app.clarification.models import Profile, QuestionTarget
    from app.clarification.rendering import question_text

    target = QuestionTarget(field=field, reason=reason, context_revision="1")
    question = question_text(target, Profile())
    intro, heading, options, guidance = question.split("\n\n")
    assert intro.strip()
    assert heading.startswith("**") and heading.endswith("**")
    assert options.startswith("1. ")
    assert guidance.strip()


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


@pytest.mark.parametrize("has_pending_question", [False, True])
def test_clarification_help_does_not_show_profile_review(monkeypatch, tmp_path, has_pending_question):
    from unittest.mock import AsyncMock

    from app.clarification.offline import OfflineLlmClient

    greeting = "hello bạn có thể làm được gì"
    explanation = "Mình có thể giúp bạn làm rõ ý tưởng nghiên cứu."
    headers = {"X-Service-Key": "test-key"}
    base = f"/api/v1/clarification/projects/{uuid4()}/sessions"
    session_id = str(uuid4())
    with _client(monkeypatch, tmp_path) as client:
        created = client.post(base, headers=headers, json={"sessionId": session_id, "originalIdea": greeting})
        assert created.status_code == 201
        view = created.json()
        url = f"{base}/{session_id}"

        def send(text):
            response = client.post(f"{url}/turns", headers=headers, json={
                "clientTurnId": str(uuid4()), "expectedRevision": view["revision"], "text": text,
            })
            assert response.status_code == 200
            return response.json()

        if has_pending_question:
            view = send("domain=education; topic=AI tutoring")
            assert view["pendingQuestion"] is not None
        monkeypatch.setattr(OfflineLlmClient, "analyze", AsyncMock(return_value={
            "acts": ["ASK_EXPLANATION"], "explanations": [explanation],
        }))
        compose = AsyncMock(side_effect=AssertionError("Help should not call the model to compose"))
        monkeypatch.setattr(OfflineLlmClient, "compose", compose)
        reply = send(greeting)
        assert reply["pendingQuestion"] == view["pendingQuestion"]
        assert reply["profile"]["id"] == view["profile"]["id"]
        assert reply["reply"]["kind"] == ("QUESTION" if has_pending_question else "NOTICE")
        assert explanation in reply["displayText"]
        assert "can_review=" not in reply["displayText"]
        compose.assert_not_awaited()

        if not has_pending_question:
            assert reply["displayText"] == f"FAKE/OFFLINE\n{explanation}"
            saved = client.get(f"{url}/messages", headers=headers).json()["items"][-1]
            assert saved["text"] == reply["displayText"]
            review = client.post(f"{url}/actions", headers=headers, json={
                "action": "review", "commandId": str(uuid4()), "expectedRevision": reply["revision"],
                "profileVersion": reply["profile"]["version"],
            })
            assert review.status_code == 200
            assert review.json()["lastReviewedVersion"] == reply["profile"]["version"]


def test_ready_profile_reply_points_to_understand_and_preserves_review(monkeypatch, tmp_path):
    headers = {"X-Service-Key": "test-key"}
    base = f"/api/v1/clarification/projects/{uuid4()}/sessions"
    session_id = str(uuid4())
    url = f"{base}/{session_id}"
    idea = "topic=AI tutoring; domain=education; research_problem=Students forget key concepts; target=Undergraduates"
    with _client(monkeypatch, tmp_path) as client:
        created = client.post(base, headers=headers, json={"sessionId": session_id, "originalIdea": idea})
        assert created.status_code == 201
        turn = client.post(f"{url}/turns", headers=headers, json={
            "clientTurnId": str(uuid4()), "expectedRevision": created.json()["revision"], "text": idea,
        })
        assert turn.status_code == 200
        view = turn.json()
        assert view["readiness"]["can_confirm"]
        assert view["lastReviewedVersion"] == view["profile"]["version"]
        assert view["profile"]["profileData"]["fields"]["topic"]["value"] == "AI tutoring"
        assert "Understand" in view["displayText"]
        assert "**Xác nhận**" in view["displayText"]
        assert "MISSING_KEYWORDS" not in view["displayText"]
        assert "LlmOutputError" not in view["displayText"]
        assert "LlmOutputError" not in (view["reply"]["explanation"] or "")
        assert "AI tutoring" not in view["displayText"]
        saved = client.get(f"{url}/messages", headers=headers).json()["items"][-1]
        assert saved["text"] == view["displayText"]

        review = client.post(f"{url}/actions", headers=headers, json={
            "action": "review", "commandId": str(uuid4()), "expectedRevision": view["revision"],
            "profileVersion": view["profile"]["version"],
        })
        assert review.status_code == 200
        assert review.json()["lastReviewedVersion"] == view["profile"]["version"]
        summary = review.json()["displayText"]
        for internal in (view["profile"]["id"], "can_review=", "can_confirm=", "search_ready=", "AI tutoring"):
            assert internal not in summary

        response = client.post(f"{url}/turns", headers=headers, json={
            "clientTurnId": str(uuid4()), "expectedRevision": review.json()["revision"], "text": "Xác nhận",
        })
        assert response.status_code == 200
        confirmed = response.json()
        assert confirmed["profile"]["clarificationStatus"] == "CLARIFIED"
        assert "Đã xác nhận" in confirmed["displayText"]
        assert "giải thích thêm" not in (confirmed["reply"]["explanation"] or "")
        assert confirmed["reply"]["options"] == ["Tìm bài báo"]


def test_router_owns_pools_for_the_app_lifespan(monkeypatch, tmp_path):
    monkeypatch.setenv("CLARIFICATION_OFFLINE", "true")
    monkeypatch.setenv("CLARIFICATION_DATA_DIR", str(tmp_path))
    app = FastAPI()
    runtime = mount(app, env_file=None)
    with TestClient(app) as client:
        pool = runtime.http_async_client
        assert pool is not None and not pool.is_closed
        assert client.get("/health/clarification").status_code == 200
    assert pool.is_closed
    assert runtime.http_async_client is None


def test_clarification_stream_finishes_with_the_saved_turn(monkeypatch, tmp_path):
    session = uuid4()
    base = f"/api/v1/clarification/projects/{session}/sessions"
    url = f"{base}/{session}"
    headers = {"X-Service-Key": "test-key"}
    with _client(monkeypatch, tmp_path) as client:
        view = client.post(base, headers=headers, json={"sessionId": str(session), "originalIdea": "AI tutoring"}).json()
        body = {"clientTurnId": str(uuid4()), "expectedRevision": view["revision"], "text": "Đối tượng là gì?"}
        assert client.post(f"{url}/turns/stream", json=body).status_code == 401
        stream = client.post(f"{url}/turns/stream", headers=headers, json=body)
        events = [json.loads(line) for line in stream.text.splitlines()]
        assert stream.status_code == 200
        assert events[0]["type"] == "status"
        assert events[-1]["type"] == "done"
        assert [e["type"] for e in events].count("status") == 3
        saved = client.get(f"{url}/messages", headers=headers).json()["items"]
        assert saved[-1]["text"] == events[-1]["view"]["displayText"]
        replay = client.post(f"{url}/retry/stream", headers=headers, json={
            "clientTurnId": body["clientTurnId"], "expectedRevision": events[-1]["view"]["revision"],
        })
        assert json.loads(replay.text)["type"] == "done"
        assert len(client.get(f"{url}/messages", headers=headers).json()["items"]) == len(saved)


def test_workspace_planning_requires_internal_auth_and_never_uses_offline_model(monkeypatch, tmp_path):
    with _client(monkeypatch, tmp_path) as client:
        url = f"/api/v1/clarification/projects/{uuid4()}/sessions/plan"
        body = {"message": "Chọn 10 bài rồi so sánh", "original_idea": "AI tutoring", "papers": []}
        assert client.post(url, json=body).status_code == 401
        response = client.post(url, json=body, headers={"X-Service-Key": "test-key"})
        assert response.status_code == 503
        assert response.json()["errorCode"] == "LLM_NOT_CONFIGURED"


def test_workspace_report_requires_internal_auth_and_an_available_model(monkeypatch, tmp_path):
    with _client(monkeypatch, tmp_path) as client:
        url = f"/api/v1/clarification/projects/{uuid4()}/sessions/report"
        body = {"question": "/compare", "section": "matrix", "snapshot": "No data", "execution_note": "No papers"}
        assert client.post(url, json=body).status_code == 401
        response = client.post(url, json=body, headers={"X-Service-Key": "test-key"})
        assert response.status_code == 503
        assert response.json()["errorCode"] == "LLM_NOT_CONFIGURED"


def test_source_tools_require_internal_auth_and_validate_before_fetch(monkeypatch, tmp_path):
    from unittest.mock import AsyncMock
    call = AsyncMock(return_value=[])
    monkeypatch.setattr("app.api.clarification.discover", call)
    with _client(monkeypatch, tmp_path) as client:
        url = f"/api/v1/clarification/projects/{uuid4()}/sessions/sources"
        body = {"action": "get_paper_details", "external_id": "W1"}
        assert client.post(url, json=body).status_code == 401
        headers = {"X-Service-Key": "test-key"}
        assert client.post(url, json={**body, "external_id": "http://localhost/private"}, headers=headers).status_code == 422
        call.assert_not_called()
        assert client.post(url, json=body, headers=headers).json() == []
        call.assert_awaited_once()


def test_source_rate_limit_does_not_leak_provider_response(monkeypatch, tmp_path):
    import httpx
    from unittest.mock import AsyncMock
    response = httpx.Response(429, request=httpx.Request("GET", "https://source.test/?api_key=private"))
    monkeypatch.setattr("app.api.clarification.discover", AsyncMock(side_effect=httpx.HTTPStatusError("private response", request=response.request, response=response)))
    with _client(monkeypatch, tmp_path) as client:
        result = client.post(f"/api/v1/clarification/projects/{uuid4()}/sessions/sources",
            json={"action": "get_paper_details", "external_id": "W1"}, headers={"X-Service-Key": "test-key"})
        assert result.status_code == 502
        assert result.json()["errorCode"] == "SOURCE_UNAVAILABLE"
        assert "private" not in result.text


def test_unindexed_seed_is_reported_without_inventing_recommendations(monkeypatch, tmp_path):
    from unittest.mock import AsyncMock
    monkeypatch.setattr("app.api.clarification.discover", AsyncMock(side_effect=LookupError("private detail")))
    with _client(monkeypatch, tmp_path) as client:
        result = client.post(f"/api/v1/clarification/projects/{uuid4()}/sessions/sources",
            json={"action": "recommend_papers", "provider": "semanticscholar", "positive_ids": ["a" * 40]},
            headers={"X-Service-Key": "test-key"})
        assert result.status_code == 422
        assert result.json()["errorCode"] == "SOURCE_SEED_NOT_FOUND"
        assert "private" not in result.text


def test_oversize_context_returns_saved_guidance_and_accepts_next_turn(monkeypatch, tmp_path):
    from app.clarification import context

    headers = {"X-Service-Key": "test-key"}
    base = f"/api/v1/clarification/projects/{uuid4()}/sessions"
    session_id = str(uuid4())
    url = f"{base}/{session_id}"
    with _client(monkeypatch, tmp_path) as client:
        opened = client.post(base, headers=headers, json={"sessionId": session_id, "originalIdea": "AI tutoring"}).json()
        payload = {"clientTurnId": str(uuid4()), "expectedRevision": opened["revision"], "text": "Mình muốn làm rõ đề tài."}
        with monkeypatch.context() as limits:
            limits.setattr(context, "MAX_CONTEXT_TOKENS", 1)
            limits.setattr(context, "HARD_CONTEXT_TOKENS", 1)
            response = client.post(f"{url}/turns", headers=headers, json=payload)
        assert response.status_code == 200
        saved = response.json()
        assert saved["pendingTurn"] is None and saved["profile"]["id"] == opened["profile"]["id"]
        assert saved["reply"]["kind"] == "NOTICE"
        assert "phần ngắn" in saved["displayText"]
        replay = client.post(f"{url}/turns", headers=headers, json=payload)
        assert replay.json()["displayText"] == saved["displayText"]
        followup = client.post(f"{url}/turns", headers=headers, json={
            "clientTurnId": str(uuid4()), "expectedRevision": saved["revision"], "text": "domain=education; topic=AI tutoring",
        })
        assert followup.status_code == 200
