"""M5 uses the same LangChain tool-calling gateway as the other AI modules."""
import asyncio
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import UUID

import pytest
from langchain_core.messages import AIMessage

from app.gaps import nodes
from app.gaps.runtime import provider_call
from app.gaps.schemas import Candidate, GenerateGapsRequest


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
