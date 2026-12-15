"""Regression tests for Clef's scoped counterexample and review paths."""
import asyncio

import pytest

from app.directions import service as svc
from app.directions.schemas import FoundPaper, GapInput, VerifyGapRequest
from app.papers.schemas import PaperMetadata


QUOTE = "We report p95 retrieval latency on CPU under sustained load."
MISSING = "We report p95 retrieval latency under sustained load."
REQUEST = VerifyGapRequest(gap=GapInput(
    title="No study reports p95 retrieval latency on CPU under sustained load.", description=""
))


def source_state(quote=QUOTE, stance="CONTRADICTING"):
    paper = PaperMetadata(source_provider="eval", external_id="W1", title="Retrieval performance",
                          abstract_text=quote, source_url="https://example.org/retrieval.pdf")
    found = FoundPaper(provider="eval", external_id=paper.external_id, title=paper.title,
                       quote=quote, stance=stance, url=paper.source_url)
    return {"req": REQUEST, "matches": [("W1", None, paper)], "classified": {"W1": found},
            "clef_keys": ["W1"]}


@pytest.mark.parametrize("verified", [True, False])
def test_early_counterexample_requires_grounded_scope(monkeypatch, verified):
    async def scope(factory, req, papers, verdict, *, early_stop=False):
        assert verdict == "CONTRADICTED" and early_stop
        assert papers[0][0].stance == "CONTRADICTING"
        return {"accepted": verified, "source_id": "P1", "conditions": [
            {"condition": "p95 under load on CPU", "status": "MATCH", "evidence": QUOTE},
        ]}

    monkeypatch.setattr(svc, "_check_scope", scope)
    engine = svc.VerificationEngine(None, None)
    state = source_state()
    assert engine.route_after_classify(state) == "verify_counterexample"
    verdict = asyncio.run(engine.verify_counterexample(state))
    if verified:
        assert verdict["counterexample_confirmed"] and verdict["verdict"] == "CONTRADICTED"
        assert verdict["synthesis"]["citation_anchors"][0].evidence_ids == ["P1"]
        assert QUOTE in verdict["reasoning"]
    else:
        assert "verdict" not in verdict
        assert engine.route_after_classify({**state, **verdict}) == "synthesize"


@pytest.mark.parametrize("found_counterexample", [True, False])
def test_contextual_paper_gets_targeted_read_and_can_remain_in_review(monkeypatch, found_counterexample):
    engine = svc.VerificationEngine(None, None)
    state = source_state(MISSING, "CONTEXTUAL")
    initial = {"verdict": "NEEDS_REVIEW", "insufficient": True, "synthesis": {}, "reasoning": "Missing CPU.",
               "scope_check": None}
    calls = []

    async def assess(current):
        if "full_text_evidence" not in current:
            return initial
        assert current["full_text_evidence"]["W1"] == QUOTE
        return {"verdict": "CONTRADICTED", "insufficient": False, "synthesis": {}, "reasoning": QUOTE,
                "scope_check": {"source_id": "P1"}}

    async def html(req, paper):
        return None

    async def pdf(factory, req, paper, focus, *, progress):
        calls.append(paper.external_id)
        if found_counterexample:
            return paper.model_copy(update={"stance": "CONTRADICTING", "quote": QUOTE}), QUOTE
        return None

    monkeypatch.setattr(engine, "_assess", assess)
    monkeypatch.setattr(svc, "_resolve_html", html)
    monkeypatch.setattr(svc, "_check_pdf", pdf)
    assert engine.route_after_classify(state) == "synthesize"
    result = asyncio.run(engine.synthesize(state))
    assert calls == ["W1"]
    assert result["full_text_attempted"]
    expected = "CONTRADICTED" if found_counterexample else "NEEDS_REVIEW"
    assert result["verdict"] == expected
    assert engine.route_after_citations({**state, **result}) == (svc.END if found_counterexample else "directions")


def test_confirmed_counterexample_bypasses_direction_nodes(monkeypatch):
    engine = svc.VerificationEngine(None, None)
    state = source_state()

    async def plan(initial):
        return {}

    async def search(initial):
        return state

    async def classify(initial):
        return {}

    async def scope(factory, req, papers, verdict, *, early_stop=False):
        return {"accepted": True, "source_id": "P1", "conditions": [
            {"condition": "p95 under load on CPU", "status": "MATCH", "evidence": QUOTE},
        ]}

    async def unexpected(state):
        pytest.fail("A confirmed counterexample must bypass synthesis and direction generation")

    monkeypatch.setattr(svc, "_check_scope", scope)
    monkeypatch.setattr(engine, "plan", plan)
    monkeypatch.setattr(engine, "search", search)
    monkeypatch.setattr(engine, "classify", classify)
    monkeypatch.setattr(engine, "synthesize", unexpected)
    monkeypatch.setattr(engine, "directions", unexpected)
    result = asyncio.run(engine.build_graph().ainvoke({"req": REQUEST}))
    assert result["verdict"] == "CONTRADICTED"
    assert "direction_list" not in result


def test_uncertain_llm_verdict_leads_to_unverified_direction_drafts(monkeypatch):
    engine = svc.VerificationEngine(None, None)
    state = source_state(QUOTE, "SUPPORTING")

    async def synthesize(factory, req, papers, texts):
        return {"verdict": "UNSUPPORTED", "reasoning_summary": "The evidence is uncertain.",
                "insufficient_evidence": False, "known_limitations": []}

    async def directions(factory, req, verdict, reasoning, *, draft, papers, repair):
        assert verdict == "NEEDS_REVIEW" and draft
        return {}

    monkeypatch.setattr(svc, "_synthesize", synthesize)
    monkeypatch.setattr(svc, "_directions", directions)
    result = asyncio.run(engine._assess(state))
    assert result["verdict"] == "NEEDS_REVIEW" and result["insufficient"]
    assert asyncio.run(engine.propose_directions({**state, **result})) == {}


@pytest.mark.parametrize("condition,accepted", [
    ("Identity of the named study", True),
    ("The paper reported measurements on CPU", False),
])
def test_bibliographic_title_can_only_ground_identity(monkeypatch, condition, accepted):
    req = VerifyGapRequest(gap=GapInput(title="Retrieval performance reports p95 on CPU.", description=""))
    paper = source_state(QUOTE, "SUPPORTING")["classified"]["W1"]

    async def tool(factory, name, schema, prompt):
        assert "[Bibliographic identity: Retrieval performance]" in prompt
        return {"source_id": "P1", "searchable": False, "conditions": [
            {"condition": condition, "status": "MATCH", "evidence": paper.title,
             "evidence_kind": "SOURCE_IDENTITY"},
            {"condition": "p95 on CPU", "status": "MATCH", "evidence": QUOTE, "evidence_kind": "PASSAGE"},
        ]}

    monkeypatch.setattr(svc, "_tool_call", tool)
    scope = asyncio.run(svc._check_scope(None, req, [(paper, QUOTE)], "EVIDENCE_SUPPORTED",
                                         allow_title_identity=True))
    assert scope["accepted"] == accepted
    if accepted:
        assert svc._scope_excerpt(QUOTE, QUOTE, scope["conditions"]) == QUOTE
