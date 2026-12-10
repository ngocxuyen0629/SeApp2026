"""Controlled live M5 eval: freeze generation and let the real model repair one bad brief.

Run with the configured M5 gateway: python -m evals.m5_evidence_link_repair
"""
import asyncio
import json
from unittest.mock import patch
from uuid import UUID, uuid4

from langchain_core.messages import AIMessage

from app.gaps import nodes
from app.gaps.schemas import GenerateGapsRequest
from app.gaps.workflow import GapWorkflowFailure, run_gap_workflow

CASE = "M5-REPAIR-001"
MISMATCH = "EVIDENCE_LINK_PREMISE_COVERAGE_MISMATCH"
SUPPORT, CONTEXT, UNRELATED = (str(UUID(int=i)) for i in (4, 5, 6))
CLAIM = "Study A did not measure delayed retention."
EXPECTED_LINKS = {SUPPORT: "SUPPORTING", CONTEXT: "CONTEXTUAL"}


def fixture():
    request = GenerateGapsRequest(
        run_id=uuid4(), context={"originalIdea": "Study delayed retention after AI tutoring.", "profileMissing": True},
        papers=[{
            "paperId": str(UUID(int=2)), "analysisId": str(UUID(int=3)), "analysisVersion": 1,
            "title": "Study A", "scope": "FULL_TEXT", "fields": {},
            "evidence": [
                {"evidenceId": SUPPORT, "field": "limitations", "text": CLAIM},
                {"evidenceId": CONTEXT, "field": "sample", "text": "Participants were first-year Python students."},
                {"evidenceId": UNRELATED, "field": "methodology", "text": "The appendix lists the office printer model."},
            ],
        }],
    )
    candidate = {
        "title": "Delayed retention in Study A", "description": CLAIM, "claim": CLAIM,
        "scope": {"problem": "Delayed retention in Study A"}, "gapType": "EVALUATION",
        "claimOrigin": "EXPLICIT_LIMITATION", "relevanceReason": "The idea is about delayed retention.",
        "premises": [
            {"id": "p1", "statement": CLAIM, "evidenceIds": [SUPPORT], "sourceKind": "DIRECT"},
            {"id": "p2", "statement": "Participants were first-year Python students.",
             "evidenceIds": [CONTEXT], "sourceKind": "DIRECT"},
        ],
    }
    brief = {
        "candidateId": "k1", "reasoningSummary": CLAIM, "inferenceSummary": "Limited to Study A.",
        "evidenceLinks": [
            {"evidenceId": SUPPORT, "relation": "SUPPORTING", "explanation": "Directly reports the missing outcome."},
            {"evidenceId": UNRELATED, "relation": "CONTEXTUAL", "explanation": "Describes the printer."},
        ],
        "questions": [], "potentialDirections": [],
        "verificationQuestions": [{"id": "q1", "question": "Did Study A measure delayed retention?", "targetKind": "CLAIM"}],
        "refutationCriteria": [{"questionId": "q1", "observation": "Study A reports a delayed test.",
                               "effect": "REFUTE", "scopeMatch": "Study A"}],
        "citationAnchors": [{"text": CLAIM, "evidenceIds": [SUPPORT]}],
    }
    return request, {
        "generate_candidates": {"candidates": [candidate]},
        "compare_candidates": {
            "decisions": [{"candidateId": "c1", "action": "KEEP", "reason": "Study-scoped limitation."}],
            "retainedCandidates": [{"action": "KEEP", "sourceCandidateIds": ["c1"]}],
        },
        "build_verification_brief": {"gaps": [brief]},
    }


async def run_case():
    request, frozen = fixture()
    live_call = nodes.provider_call
    repair_errors = []

    async def provider(runtime, deadline, node, kwargs):
        if node == "repair_output":
            repair_errors.extend(json.loads(kwargs["messages"][-1]["content"])["validationErrors"])
            return await live_call(runtime, deadline, node, kwargs)
        return AIMessage(content="", tool_calls=[{"name": node, "args": frozen[node], "id": node}])

    with patch.object(nodes, "provider_call", provider):
        try:
            result = await run_gap_workflow(request)
        except GapWorkflowFailure as exc:
            return {"case": CASE, "passed": False, "error": exc.error_code, "repairErrors": repair_errors,
                    "trace": [(step.node, step.status, step.error_code) for step in exc.workflow_trace]}

    gap = result.gaps[0]
    links = {str(link.evidence_id): link.relation for link in gap.evidence_links}
    passed = (len(result.gaps) == 1 and gap.verification_brief.claim == CLAIM
              and len(gap.evidence_links) == len(EXPECTED_LINKS) and links == EXPECTED_LINKS)
    return {"case": CASE, "passed": passed, "links": links, "repairErrors": repair_errors,
            "trace": [(step.node, step.status, step.error_code) for step in result.workflow_trace]}


if __name__ == "__main__":
    print(json.dumps(asyncio.run(run_case())))
