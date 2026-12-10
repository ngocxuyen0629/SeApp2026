import asyncio
import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import gaps
from app.gaps import workflow as gap_workflow
from app.gaps.runtime import GapRunLimiter
from app.core.citation_anchors import CitationAnchor
from app.gaps.schemas import Candidate, ComparisonResult, Gap, GenerateGapsRequest, GenerateGapsResponse, VerificationBrief
from app.gaps.validation import GapValidationError
from app.gaps.workflow import _guard_citations, _tracked


def test_gap_progress_reports_actual_node_before_execution():
    events = []

    async def node(state):
        events.append("executed")
        return {}

    state = {"trace": [], "progress": events.append}
    assert asyncio.run(_tracked("generate_candidates", node)(state)) == {}
    assert events == ["generate_candidates", "executed"]
    assert state["trace"][0].status == "COMPLETED"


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


def test_citation_guard_allows_one_repair_then_rejects_missing_citations(caplog):
    brief = SimpleNamespace(citation_anchors=[])
    state = {"request": SimpleNamespace(run_id=uuid4()), "repairCount": 0,
             "result": SimpleNamespace(gaps=[SimpleNamespace(verification_brief=brief, potential_directions=[])])}
    assert asyncio.run(_guard_citations(state)) == {
        "validationErrors": [{"code": "GAP_CITATION_REQUIRED", "gapIndexes": [0]}]}
    state["repairCount"] = 1
    with pytest.raises(GapValidationError, match="GAP_CITATION_REQUIRED"):
        asyncio.run(_guard_citations(state))
    assert "GAP_CITATION_REQUIRED" in caplog.text
    brief.citation_anchors.append("already validated")
    assert asyncio.run(_guard_citations(state)) == {}


def test_gap_graph_sends_citation_failure_to_repair_and_rechecks(monkeypatch):
    brief = VerificationBrief.model_construct()
    repair_errors = []

    async def passthrough(_state):
        return {}

    async def compare(_state):
        return {"comparison": ComparisonResult.model_construct(candidates=[Candidate.model_construct(candidate_id="retained")])}

    async def repair(state):
        repair_errors.extend(state["validationErrors"])
        brief.citation_anchors.append(CitationAnchor(text="Cited finding.", evidence_ids=[str(uuid4())]))
        return {"repairCount": 1}

    def validate(_state):
        return {"validationErrors": [], "result": GenerateGapsResponse.model_construct(
            gaps=[Gap.model_construct(verification_brief=brief, potential_directions=[])], workflow_trace=[])}

    monkeypatch.setattr(gap_workflow.gap_nodes, "generate_candidates", passthrough)
    monkeypatch.setattr(gap_workflow.gap_nodes, "compare_candidates", compare)
    monkeypatch.setattr(gap_workflow.gap_nodes, "build_verification_brief", passthrough)
    monkeypatch.setattr(gap_workflow.gap_nodes, "repair_output", repair)
    monkeypatch.setattr(gap_workflow, "validate_output", validate)
    request = GenerateGapsRequest.model_construct(run_id=uuid4())
    phases = []
    result = asyncio.run(gap_workflow.run_gap_workflow(request, progress=phases.append))
    assert phases[-4:] == ["guard_citations", "repair_output", "validate_output", "guard_citations"]
    assert repair_errors == [{"code": "GAP_CITATION_REQUIRED", "gapIndexes": [0]}]
    assert result.workflow_trace[-4].error_code == "GAP_CITATION_REQUIRED"


def test_gap_guard_requires_citations_on_each_draft_direction():
    brief = SimpleNamespace(citation_anchors=["validated"])
    drafts = [SimpleNamespace(citation_anchors=["validated"]), SimpleNamespace(citation_anchors=[])]
    state = {"request": SimpleNamespace(run_id=uuid4()), "repairCount": 0,
             "result": SimpleNamespace(gaps=[SimpleNamespace(verification_brief=brief, potential_directions=drafts)])}
    assert asyncio.run(_guard_citations(state)) == {
        "validationErrors": [{"code": "DIRECTION_CITATION_REQUIRED", "directions": [{"gapIndex": 0, "directionIndex": 1}]}]}
