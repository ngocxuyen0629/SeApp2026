"""Controlled live M5 eval: freeze generation and let the real model repair one bad brief.

Run with the configured M5 gateway: python -m evals.m5_evidence_link_repair
"""
import argparse
import asyncio
import json
from unittest.mock import patch
from contextlib import nullcontext
from uuid import UUID, uuid4

from langchain_core.messages import AIMessage

from app.gaps import nodes
from app.gaps.prompt_context import PromptContext, translate_refs
from app.gaps.schemas import GenerateGapsRequest
from app.gaps.workflow import GapWorkflowFailure, run_gap_workflow

CASE = "M5-REPAIR-001"
MISMATCH = "EVIDENCE_LINK_PREMISE_COVERAGE_MISMATCH"
COUNTER_MISMATCH = "COUNTEREVIDENCE_REQUIRES_CONTRADICTING_LINK"
SUPPORT, CONTEXT, UNRELATED = (str(UUID(int=i)) for i in (4, 5, 6))
CLAIM = "Study A did not measure delayed retention."
EXPECTED_LINKS = {SUPPORT: "SUPPORTING", CONTEXT: "CONTEXTUAL"}


def fixture(counter_link=None, *, link_error="both"):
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
    outputs = {
        "generate_candidates": {"candidates": [candidate]},
        "compare_candidates": {
            "decisions": [{"candidateId": "c1", "action": "KEEP", "reason": "Study-scoped limitation."}],
            "retainedCandidates": [{"action": "KEEP", "sourceCandidateIds": ["c1"]}],
        },
        "build_verification_brief": {"gaps": [brief]},
    }
    if counter_link:
        request.papers[0].evidence[2].text = "A published correction states that Study A measured six-week retention."
        outputs["compare_candidates"]["retainedCandidates"][0]["counterEvidenceIds"] = [UNRELATED]
        brief["evidenceLinks"][1] = {
            "evidenceId": CONTEXT, "relation": "CONTEXTUAL", "explanation": "Identifies the participants.",
        }
        if counter_link == "wrong-relation":
            brief["evidenceLinks"].append({
                "evidenceId": UNRELATED, "relation": "CONTEXTUAL", "explanation": "A later correction was published.",
            })
    else:
        if link_error == "missing":
            brief["evidenceLinks"].pop()
        elif link_error == "unexpected":
            brief["evidenceLinks"].append({
                "evidenceId": CONTEXT, "relation": "CONTEXTUAL", "explanation": "Identifies the participants.",
            })
    return request, outputs


async def run_case(counter_link=None, *, link_error="both", generate_brief=False, missing_citation=False):
    request, frozen = fixture(counter_link, link_error=link_error)
    if counter_link:
        case = f"M5-REPAIR-002-{counter_link}"
    else:
        case = f"{CASE}-{'live-brief' if generate_brief else link_error}"
    if missing_citation:
        case += "-missing-citation"
        frozen["build_verification_brief"]["gaps"][0]["citationAnchors"] = []
    expected_links = {**EXPECTED_LINKS, UNRELATED: "CONTRADICTING"} if counter_link else EXPECTED_LINKS
    live_call = nodes.provider_call
    repair_errors = []

    async def provider(runtime, deadline, node, kwargs):
        if node == "repair_output":
            errors = json.loads(kwargs["messages"][-1]["content"])["validationErrors"]
            repair_errors.extend(translate_refs(errors, PromptContext(request).originals))
            return await live_call(runtime, deadline, node, kwargs)
        if node == "build_verification_brief" and generate_brief:
            return await live_call(runtime, deadline, node, kwargs)
        return AIMessage(content="", tool_calls=[{"name": node, "args": frozen[node], "id": node}])

    # Frozen errors use the compact evidenceLinks contract. Live briefs follow the configured mode.
    mode = nullcontext() if generate_brief else patch.object(nodes.settings, "m5_extended_prompt_prefix", False)
    with mode, patch.object(nodes, "provider_call", provider):
        try:
            result = await run_gap_workflow(request)
        except GapWorkflowFailure as exc:
            return {"case": case, "passed": False, "idsPassed": False, "error": exc.error_code, "repairErrors": repair_errors,
                    "trace": [(step.node, step.status, step.error_code) for step in exc.workflow_trace]}

    gap = result.gaps[0]
    links = {str(link.evidence_id): link.relation for link in gap.evidence_links}
    ids_passed = (len(result.gaps) == 1 and len(gap.evidence_links) == len(expected_links)
                  and links.keys() == expected_links.keys())
    passed = ids_passed and gap.verification_brief.claim == CLAIM and links == expected_links
    return {"case": case, "passed": passed, "idsPassed": ids_passed, "links": links, "repairErrors": repair_errors,
            "trace": [(step.node, step.status, step.error_code) for step in result.workflow_trace]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--counter-link", choices=["missing", "wrong-relation"])
    modes.add_argument("--link-error", choices=["missing", "unexpected", "both"], default="both")
    modes.add_argument("--generate-brief", action="store_true")
    parser.add_argument("--missing-citation", action="store_true", help="Remove the citation from the frozen brief.")
    args = parser.parse_args()
    if args.generate_brief and args.missing_citation:
        parser.error("--missing-citation requires a frozen brief")
    print(json.dumps(asyncio.run(run_case(args.counter_link, link_error=args.link_error,
                                         generate_brief=args.generate_brief, missing_citation=args.missing_citation))))
