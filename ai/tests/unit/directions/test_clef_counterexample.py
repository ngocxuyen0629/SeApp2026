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
    async def scope(factory, req, papers, verdict, *, early_stop=False, study_abstracts=None):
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
        assert engine.route_after_counterexample({**state, **verdict}) == "guard_citations"
        assert verdict["synthesis"]["citation_anchors"][0].evidence_ids == ["P1"]
        assert QUOTE in verdict["reasoning"]
    else:
        assert "verdict" not in verdict
        assert engine.route_after_counterexample({**state, **verdict}) == "synthesize"


@pytest.mark.parametrize("found_counterexample", [True, False])
def test_contextual_paper_gets_targeted_read_and_can_remain_in_review(monkeypatch, found_counterexample):
    engine = svc.VerificationEngine(None, None)
    state = source_state(MISSING, "CONTEXTUAL")
    initial = {"verdict": "NEEDS_REVIEW", "insufficient": True,
               "synthesis": {"citation_anchors": [svc.CitationAnchor(text=MISSING, evidence_ids=["P1"])]},
               "reasoning": MISSING,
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

    async def confirm(current, candidates):
        return None

    monkeypatch.setattr(engine, "_assess", assess)
    monkeypatch.setattr(svc, "_resolve_html", html)
    monkeypatch.setattr(svc, "_check_pdf", pdf)
    monkeypatch.setattr(engine, "_confirm_counterexample", confirm)
    assert engine.route_after_classify(state) == "synthesize"
    result = asyncio.run(engine.prepare_assessment(state))
    assert calls == ["W1"]
    assert result["full_text_attempted"]
    expected = "CONTRADICTED" if found_counterexample else "NEEDS_REVIEW"
    assert "verdict" not in result
    assert result["assessment"]["verdict"] == expected
    assert engine.route_after_synthesize({**state, **result}) == "guard_citations"
    finalized = asyncio.run(engine.finalize_verdict({**state, **result}))
    assert finalized["verdict"] == expected
    assert engine.route_after_finalize({**state, **result, **finalized}) == "guard_citations"


def test_confirmed_counterexample_bypasses_direction_nodes(monkeypatch):
    phases = []
    engine = svc.VerificationEngine(None, None, phases.append)
    state = source_state()

    async def plan(initial):
        return {}

    async def search(initial):
        return state

    async def classify(initial):
        return {}

    async def scope(factory, req, papers, verdict, *, early_stop=False, study_abstracts=None):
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
    graph = engine.build_graph()
    assert "verify_counterexample" in graph.get_graph().nodes
    assert "finalize_verdict" in graph.get_graph().nodes
    assert "guard_direction_citations" not in graph.get_graph().nodes
    result = asyncio.run(graph.ainvoke({"req": REQUEST}))
    assert result["verdict"] == "CONTRADICTED"
    assert "direction_list" not in result
    assert phases == ["confirm_counterexample", "guard_verification_citations"]
    assert result["synthesis"]["citation_anchors"][0].evidence_ids == ["P1"]


def test_final_guard_rejects_a_counterexample_citation_missing_from_the_report():
    engine = svc.VerificationEngine(None, None)
    state = {**source_state(), "counterexample_confirmed": True, "reasoning": QUOTE,
             "synthesis": {"citation_anchors": [svc.CitationAnchor(text="Different sentence.", evidence_ids=["P1"])]}}

    first = asyncio.run(engine.guard_citations(state))
    assert first == {"citation_repair": True, "counterexample_confirmed": False}
    assert engine.route_after_citations(first) == "synthesize"
    with pytest.raises(svc.VerificationError) as exc:
        asyncio.run(engine.guard_citations({**state, **first}))
    assert exc.value.code == "M6_CITATION_REQUIRED"


@pytest.mark.parametrize("repair_succeeds", [True, False])
def test_early_counterexample_repairs_citations_with_the_same_prompt(monkeypatch, repair_succeeds):
    prompts = []

    async def tool(factory, name, schema, prompt):
        assert name == "check_verification_scope"
        prompts.append((schema, prompt))
        return {"source_id": "P1", "searchable": False, "reasoning_quote": QUOTE,
                "conditions": [{"condition": "p95 under load on CPU", "status": "MATCH",
                                "evidence": QUOTE, "evidence_kind": "PASSAGE"}]}

    monkeypatch.setattr(svc, "_tool_call", tool)
    engine = svc.VerificationEngine(None, None)
    state = source_state()
    state.update(asyncio.run(engine.verify_counterexample(state)))
    state["synthesis"]["citation_anchors"] = [svc.CitationAnchor(text="Wrong citation.", evidence_ids=["P1"])]
    state.update(asyncio.run(engine.guard_citations(state)))
    assert engine.route_after_citations(state) == "verify_counterexample"
    assert engine.counterexample_keys(state) == set()

    state.update(asyncio.run(engine.verify_counterexample(state)))
    assert engine.route_after_counterexample(state) == "guard_citations"
    (first_schema, first_prompt), (retry_schema, retry_prompt) = prompts
    assert first_schema == retry_schema
    assert retry_prompt.startswith(first_prompt + "\n\nValidation error M6_CITATION_REQUIRED:")
    assert "P1" in retry_prompt[len(first_prompt):]
    assert "Wrong citation." not in retry_prompt

    if repair_succeeds:
        state.update(asyncio.run(engine.guard_citations(state)))
        assert state["verdict"] == "CONTRADICTED"
        assert state["counterexample_retry"] is None
        assert engine.route_after_citations(state) == svc.END
    else:
        state["synthesis"]["citation_anchors"] = [svc.CitationAnchor(text="Wrong again.", evidence_ids=["P1"])]
        with pytest.raises(svc.VerificationError) as exc:
            asyncio.run(engine.guard_citations(state))
        assert exc.value.code == "M6_CITATION_REQUIRED"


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


@pytest.mark.parametrize("abstract,accepted", [
    ("This paper presents FastIR: a method for document retrieval.", True),
    ("Prior work FastIR reports results for document retrieval.", False),
])
def test_verified_full_text_resolves_only_papers_own_short_name(monkeypatch, abstract, accepted):
    req = VerifyGapRequest(gap=GapInput(title="The FastIR paper does not report p95 on CPU.", description=""))
    paper = source_state()["classified"]["W1"].model_copy(update={"pdf_page": 3})

    async def tool(factory, name, schema, prompt):
        assert ("[Bibliographic identity: Retrieval performance]" in prompt) is accepted
        return {"source_id": "P1", "searchable": False, "conditions": [
            {"condition": "Identity of the named study", "status": "UNKNOWN", "evidence": paper.title,
             "evidence_kind": "SOURCE_IDENTITY"},
            {"condition": "p95 on CPU", "status": "MATCH", "evidence": QUOTE, "evidence_kind": "PASSAGE"},
        ]}

    monkeypatch.setattr(svc, "_tool_call", tool)
    scope = asyncio.run(svc._check_scope(None, req, [(paper, QUOTE)], "CONTRADICTED", early_stop=True,
                                         study_abstracts={"P1": abstract}))
    assert scope["accepted"] == accepted


@pytest.mark.parametrize("confirmed", [True, False])
def test_named_abstract_is_rechecked_before_downloading_full_text(monkeypatch, confirmed):
    engine = svc.VerificationEngine(None, None)
    state = source_state(MISSING, "CONTEXTUAL")
    state["req"] = VerifyGapRequest(gap=GapInput(
        title="The retrieval abstract (DOI 10.1234/exact) reports p95 on CPU.", description=""
    ))
    metadata = state["matches"][0][2].model_copy(update={"doi": "10.1234/exact"})
    state["matches"] = [("W1", None, metadata)]
    initial = {"verdict": "NEEDS_REVIEW", "insufficient": True,
               "synthesis": {"pdf_candidate_id": "P1"}}

    async def assess(current):
        if current["classified"]["W1"].stance == "SUPPORTING":
            return {"verdict": "EVIDENCE_SUPPORTED", "insufficient": False}
        return initial

    async def classify(factory, req, paper, *, recheck_named_abstract):
        assert recheck_named_abstract and paper is metadata
        return state["classified"]["W1"].model_copy(update={
            "stance": "SUPPORTING" if confirmed else "CONTEXTUAL", "quote": metadata.abstract_text,
        })

    async def unexpected(*args):
        pytest.fail("A claim about an abstract must use evidence from that abstract")

    monkeypatch.setattr(engine, "_assess", assess)
    monkeypatch.setattr(svc, "_classify", classify)
    monkeypatch.setattr(svc, "_resolve_html", unexpected)
    result = asyncio.run(engine.synthesize(state))
    assert result["named_abstract_rechecked"]
    assert result["verdict"] == ("EVIDENCE_SUPPORTED" if confirmed else "NEEDS_REVIEW")
