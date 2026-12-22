"""M5 uses the same LangChain tool-calling gateway as the other AI modules."""
import asyncio
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from app.api import gaps
from app.gaps import nodes
from app.core.config import settings
from app.gaps.prompt_context import PromptContext, translate_refs
from app.gaps.workflow import GapWorkflowFailure, run_gap_workflow
from app.gaps.runtime import GapRunLimiter, M5BodyLimit, provider_call
from app.gaps.schemas import Candidate, GenerateGapsRequest
from evals import m5_evidence_link_repair as repair_eval


@pytest.fixture(autouse=True)
def compact_gateway(monkeypatch):
    # These fixtures return the original evidenceLinks contract.
    monkeypatch.setattr(settings, "m5_extended_prompt_prefix", False)


def test_matrix_uses_local_typed_ids_without_rewriting_text():
    request, _ = repair_eval.fixture()
    paper = request.papers[0]
    paper.paper_id = paper.evidence[0].evidence_id
    source = str(paper.paper_id)
    paper.evidence[0].text = f"E1 and {source}"
    context = PromptContext(request)
    row = json.loads(context.matrix)["snapshot"]["papers"][0]
    assert row["paperId"] == "P1" and row["evidence"][0]["evidenceId"] == "E1"
    assert row["evidence"][0]["text"] == paper.evidence[0].text
    assert str(request.run_id) not in context.matrix
    data = {"candidateId": "E1", "citationAnchors": [{"text": "E1", "evidenceIds": ["E1"]}],
            "counter_evidence_ids": ["E1", "P1", "E999"], "comparedPaperIds": ["P1"]}
    decoded = translate_refs(data, context.originals)
    assert decoded["citationAnchors"] == [{"text": "E1", "evidenceIds": [source]}]
    assert decoded["counter_evidence_ids"] == [source, "P1", "E999"]
    assert decoded["comparedPaperIds"] == [source]
    assert decoded["candidateId"] == "E1"
    assert translate_refs(decoded, context.aliases) == data


def test_shared_prefix_and_short_ids_preserve_validated_gap_output(monkeypatch):
    request, outputs = repair_eval.fixture(link_error="missing")
    request.context.profile_missing = False
    request.context.profile_id = uuid4()
    outputs["build_verification_brief"]["gaps"][0]["evidenceLinks"].append({
        "evidenceId": repair_eval.CONTEXT, "relation": "CONTEXTUAL", "explanation": "Study participants."})
    calls = []
    context = PromptContext(request)

    async def invoke(runtime, deadline, node, kwargs):
        calls.append(kwargs)
        args = outputs[node] if len(calls) <= 3 else translate_refs(outputs[node], context.aliases)
        return AIMessage(content="", tool_calls=[{"name": node, "args": args, "id": node}])

    monkeypatch.setattr(nodes, "_get_client", lambda: object())
    monkeypatch.setattr(nodes, "provider_call", invoke)
    reference = asyncio.run(run_gap_workflow(request))
    request.run_id = uuid4()
    result = asyncio.run(run_gap_workflow(request))
    assert len(calls) == 6  # Both runs must execute all three model steps, even for the same profile.
    assert result.gaps == reference.gaps and result.gaps
    generate, compare, brief = calls[3:]
    assert generate["messages"] == compare["messages"][:-1]
    assert generate["messages"][1]["content"] == context.matrix
    assert generate["tools"] == compare["tools"]
    assert generate["tool_choice"] != compare["tool_choice"]
    assert '"format": "uuid"' not in json.dumps(generate["tools"])
    assert repair_eval.CONTEXT not in json.dumps(brief["messages"])
    assert "papers" not in json.loads(brief["messages"][-1]["content"])["snapshot"]


def test_colliding_local_ids_are_disambiguated_before_brief_without_changing_evidence():
    _, outputs = repair_eval.fixture()
    draft = outputs["generate_candidates"]["candidates"][0]
    draft["premises"][1]["id"] = "p1"
    draft["assumptions"] = [{"id": "p1", "statement": "Not established."},
                            {"id": "premise2", "statement": "Additional assumption."}]
    candidate = Candidate.model_validate({**draft, "candidateId": "k1"})
    sources = [p.evidence_ids for p in candidate.premises]
    nodes._deduplicate_local_ids(candidate)
    ids = [x.id for x in (*candidate.premises, *candidate.assumptions)]
    assert len(set(ids)) == 4
    assert ids[0] == "p1" and ids[-1] == "premise2"
    assert [p.evidence_ids for p in candidate.premises] == sources
    saved = candidate.model_dump()
    nodes._deduplicate_local_ids(candidate)
    assert candidate.model_dump() == saved


def test_generate_caps_papers_and_retains_the_http_body_limit(monkeypatch):
    workflow = AsyncMock(return_value={
        "model": "test", "promptVersion": "test", "graphVersion": "test",
        "warnings": [], "workflowTrace": [], "gaps": [],
    })
    monkeypatch.setattr(gaps, "configuration_issues", lambda: [])
    monkeypatch.setattr(gaps, "run_gap_workflow", workflow)
    app = FastAPI()
    app.add_middleware(M5BodyLimit)
    app.include_router(gaps.router)
    app.state.m5_limiter = GapRunLimiter(1)
    papers = [
        {"paperId": str(uuid4()), "title": "Study", "analysisId": str(uuid4()),
         "analysisVersion": 1, "scope": "FULL_TEXT", "fields": {},
         "evidence": [{"evidenceId": str(uuid4()), "field": "methodology", "text": "a" * 13000}]}
        for _ in range(11)
    ]
    payload = {"runId": str(uuid4()), "context": {"originalIdea": "Retention", "profileMissing": True}}
    with TestClient(app) as client:
        assert client.post("/api/v1/gaps/generate", json={**payload, "papers": papers[:10]}).status_code == 200
        assert client.post("/api/v1/gaps/generate", json={**payload, "papers": papers}).status_code == 422
        oversized = {**payload, "context": {**payload["context"], "originalIdea": "a" * 1048576}, "papers": papers[:1]}
        assert client.post("/api/v1/gaps/generate", json=oversized).status_code == 413
        assert client.post("/api/v1/gaps/generate/stream", json=oversized).status_code == 413
    workflow.assert_awaited_once()


def test_provider_call_binds_tools_and_invokes_gateway():
    message = AIMessage(content="", tool_calls=[{
        "name": "generate_candidates", "args": {"candidates": []}, "id": "call-1",
    }])
    bound = Mock(ainvoke=AsyncMock(return_value=message))
    client = Mock()
    client.bind_tools.return_value = bound
    runtime = {"client": client, "model": "test"}
    tools = [{"type": "function", "function": {"name": "generate_candidates"}}]
    messages = [{"role": "user", "content": "snapshot"}]

    result = asyncio.run(provider_call(runtime, time.monotonic() + 10, "generate_candidates", {
        "tools": tools, "tool_choice": "generate_candidates", "messages": messages,
    }))

    assert result is message
    client.bind_tools.assert_called_once_with(tools, tool_choice="generate_candidates")
    bound.ainvoke.assert_awaited_once_with(messages)
    assert runtime["providerAttempts"] == 1


@pytest.mark.parametrize("include_paraphrase", [False, True])
def test_compare_keeps_original_candidate_by_source_id(monkeypatch, include_paraphrase):
    evidence_id = str(UUID(int=4))
    original = Candidate(
        candidate_id="c1", title="Retention", description="Measure later outcomes",
        gap_type="EVALUATION", claim_origin="POTENTIAL_GAP", claim="Retention needs evaluation",
        scope={"problem": "Retention"}, relevance_reason="The study measured immediate gains",
        premises=[{"id": "p1", "statement": "Immediate gains were measured",
                   "evidenceIds": [evidence_id], "sourceKind": "DIRECT"}],
    )
    retained = {"action": "KEEP", "sourceCandidateIds": ["c1"]}
    if include_paraphrase:
        retained["candidate"] = {
            **original.model_dump(mode="json", by_alias=True,
                                  exclude={"candidate_id", "counter_evidence_ids", "comparison_summary"}),
            "claim": "A different claim from the gateway",
        }
    reply = {
        "decisions": [{"candidateId": "c1", "action": "KEEP", "reason": "Relevant evidence"}],
        "retainedCandidates": [retained],
    }
    message = AIMessage(content="", tool_calls=[{
        "name": "compare_candidates", "args": reply, "id": "call-2",
    }])
    gateway = SimpleNamespace(bind_tools=lambda *_args, **_kwargs: SimpleNamespace(
        ainvoke=AsyncMock(return_value=message),
    ))
    monkeypatch.setattr(nodes, "_get_client", lambda: gateway)
    state = {
        "request": GenerateGapsRequest(
            run_id=UUID(int=1), context={"originalIdea": "Retention", "profileMissing": True},
            papers=[{"paperId": str(UUID(int=2)), "title": "Immediate gains",
                     "analysisId": str(UUID(int=3)), "analysisVersion": 1,
                     "scope": "FULL_TEXT", "fields": {},
                     "evidence": [{"evidenceId": evidence_id, "field": "methodology",
                                   "text": "We evaluated learning immediately."}]}],
        ),
        "candidates": [original],
        "deadline": time.monotonic() + 10,
        "runtime": {"llmCallCount": 1, "model": "test"},
    }

    result = asyncio.run(nodes.compare_candidates(state))["comparison"]

    assert result.candidates[0].claim == original.claim
    assert result.candidates[0].premises == original.premises


@pytest.mark.parametrize("fix_links", [False, True])
@pytest.mark.parametrize(("counter_link", "link_error"), [
    (None, "missing"), (None, "unexpected"), (None, "both"),
    ("missing", "both"), ("wrong-relation", "both"),
])
def test_gap_link_repair_reports_exact_ids_and_revalidates(monkeypatch, caplog, fix_links, counter_link, link_error):
    async def repair(_runtime, _deadline, node, kwargs):
        payload = json.loads(kwargs["messages"][-1]["content"])
        annotations = payload["draftAnnotations"]
        if fix_links:
            links = annotations["gaps"][0]["evidenceLinks"]
            if counter_link:
                links[2:] = [{"evidenceId": repair_eval.UNRELATED, "relation": "CONTRADICTING",
                              "explanation": "A correction reports the missing outcome."}]
            else:
                links[1:] = [{"evidenceId": repair_eval.CONTEXT, "relation": "CONTEXTUAL",
                              "explanation": "Identifies the study population."}]
        return AIMessage(content="", tool_calls=[{"name": node, "args": annotations, "id": "repair"}])

    monkeypatch.setattr(nodes, "_get_client", lambda: object())
    monkeypatch.setattr(nodes, "provider_call", repair)
    result = asyncio.run(repair_eval.run_case(counter_link, link_error=link_error))

    if counter_link:
        code = repair_eval.COUNTER_MISMATCH
        details = {"missingContradictingEvidenceIds": [repair_eval.UNRELATED]}
    else:
        code = repair_eval.MISMATCH
        details = {
            "missingEvidenceIds": [] if link_error == "unexpected" else [repair_eval.CONTEXT],
            "unexpectedEvidenceIds": [] if link_error == "missing" else [repair_eval.UNRELATED],
        }
    assert result["repairErrors"] == [{"code": code, "candidateId": "k1", **details}]
    assert f"stage=validate_output attempt=1 codes=['{code}']" in caplog.text
    assert result["passed"] is fix_links
    assert result["idsPassed"] is fix_links
    assert [node for node, _, _ in result["trace"]].count("repair_output") == 1
    assert [node for node, _, _ in result["trace"]].count("validate_output") == 2
    if not fix_links:
        assert result["error"] == "GAP_AI_INVALID_OUTPUT"
        assert result["trace"][-1] == ("validate_output", "FAILED", code)
        assert f"stage=validate_output attempt=2 code={code}" in caplog.text


@pytest.mark.parametrize(("reply", "code"), [
    (AIMessage(content="", response_metadata={"finish_reason": "length"}), "MODEL_OUTPUT_TRUNCATED"),
    (AIMessage(content="Unstructured reply"), "TOOL_ARGUMENTS_MISSING_OR_INVALID"),
    (AIMessage(content="", tool_calls=[{
        "name": "compare_candidates", "args": {"decisions": []}, "id": "compare",
    }]), "MODEL_OUTPUT_SCHEMA_INVALID"),
])
def test_compare_failure_keeps_diagnostic_in_trace_and_log(monkeypatch, caplog, reply, code):
    request, frozen = repair_eval.fixture()
    generated = AIMessage(content="", tool_calls=[{
        "name": "generate_candidates", "args": frozen["generate_candidates"], "id": "generate",
    }])
    monkeypatch.setattr(nodes, "_get_client", lambda: object())
    monkeypatch.setattr(nodes, "provider_call", AsyncMock(side_effect=[generated, reply]))

    with pytest.raises(GapWorkflowFailure) as failure:
        asyncio.run(run_gap_workflow(request))

    assert failure.value.error_code == "GAP_AI_INVALID_OUTPUT"
    assert failure.value.workflow_trace[-1].error_code == code
    assert f"stage=compare_candidates attempt=1 code={code}" in caplog.text


def test_live_brief_eval_uses_the_brief_reply_without_injecting_an_error(monkeypatch):
    _, frozen = repair_eval.fixture(link_error="unexpected")
    brief = frozen["build_verification_brief"]
    links = brief["gaps"][0]["evidenceLinks"]
    links[:] = [link for link in links if link["evidenceId"] != repair_eval.UNRELATED]
    provider = AsyncMock(return_value=AIMessage(content="", tool_calls=[{
        "name": "build_verification_brief", "args": brief, "id": "brief",
    }]))
    monkeypatch.setattr(nodes, "_get_client", lambda: object())
    monkeypatch.setattr(nodes, "provider_call", provider)

    result = asyncio.run(repair_eval.run_case(generate_brief=True))

    assert result["idsPassed"]
    assert result["repairErrors"] == []
    assert provider.await_count == 1
    assert provider.await_args.args[2] == "build_verification_brief"


@pytest.mark.parametrize("needs_link_repair", [False, True])
def test_gap_graph_accepts_missing_citations_but_still_validates_evidence_links(monkeypatch, needs_link_repair):
    request, frozen = repair_eval.fixture(link_error="missing")
    brief = frozen["build_verification_brief"]["gaps"][0]
    context_link = {"evidenceId": repair_eval.CONTEXT, "relation": "CONTEXTUAL",
                    "explanation": "Identifies the study population."}
    brief["citationAnchors"] = [{"text": repair_eval.CLAIM, "evidenceIds": [str(UUID(int=99))]}]
    brief["potentialDirections"] = [{"title": "Test retention", "rationale": "Evaluate the delayed outcome."}]
    if not needs_link_repair:
        brief["evidenceLinks"].append(context_link)
    calls = []

    async def provider(_runtime, _deadline, node, kwargs):
        calls.append(node)
        if node in frozen:
            output = frozen[node]
        else:
            output = json.loads(kwargs["messages"][-1]["content"])["draftAnnotations"]
            assert node == "repair_output"
            output["gaps"][0]["evidenceLinks"].append(context_link)
        return AIMessage(content="", tool_calls=[{"name": node, "args": output, "id": node}])

    monkeypatch.setattr(nodes, "_get_client", lambda: object())
    monkeypatch.setattr(nodes, "provider_call", provider)
    result = asyncio.run(run_gap_workflow(request))

    repairs = ["repair_output"] if needs_link_repair else []
    assert calls == ["generate_candidates", "compare_candidates", "build_verification_brief", *repairs]
    assert result.workflow_trace[-1].node == "validate_output"
    assert result.workflow_trace[-1].status == "COMPLETED"
    assert not result.gaps[0].verification_brief.citation_anchors
    assert not result.gaps[0].potential_directions[0].citation_anchors
