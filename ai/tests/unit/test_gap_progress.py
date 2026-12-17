import asyncio
import json
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from langgraph.runtime import Runtime

from app.api import gaps
from app.gaps.runtime import GapRunLimiter
from app.gaps.schemas import GenerateGapsResponse
from app.gaps.workflow import _tracked


def test_gap_progress_reports_actual_node_before_execution():
    events = []

    async def node(state):
        events.append("executed")
        return {}

    runtime = Runtime(context={"trace": [], "progress": events.append, "deadline": 0})
    update = asyncio.run(_tracked("generate_candidates", node)({"trace": []}, runtime))
    assert events == ["generate_candidates", "executed"]
    assert update["trace"][0].status == "COMPLETED"


def test_gap_stream_reports_progress_and_final_result(monkeypatch):
    async def workflow(request, progress):
        progress("generate_candidates")
        progress("compare_candidates")
        return GenerateGapsResponse(model="test", prompt_version="test", graph_version="test",
                                    warnings=[], workflow_trace=[], gaps=[])

    monkeypatch.setattr(gaps, "configuration_issues", lambda: [])
    monkeypatch.setattr(gaps, "run_gap_workflow", workflow)
    app = FastAPI()
    app.include_router(gaps.router)
    app.state.m5_limiter = GapRunLimiter(1)
    paper = {"paperId": str(uuid4()), "title": "Study", "analysisId": str(uuid4()),
             "analysisVersion": 1, "scope": "FULL_TEXT", "fields": {},
             "evidence": [{"evidenceId": str(uuid4()), "field": "methodology", "text": "evidence"}]}
    payload = {"runId": str(uuid4()), "context": {"originalIdea": "Retention", "profileMissing": True}, "papers": [paper]}
    with TestClient(app) as client:
        response = client.post("/api/v1/gaps/generate/stream", json=payload)
    assert response.status_code == 200
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    assert [event["type"] for event in events] == ["progress", "progress", "result"]
    assert [event["phase"] for event in events[:2]] == ["generate_candidates", "compare_candidates"]
