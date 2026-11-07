"""Offline unit tests for the M6 gap verification pipeline (fake LLM + fake OpenAlex)."""

import asyncio

from app.directions import service as svc
from app.directions.schemas import GapInput, GapEvidenceInput, VerifyGapRequest, VerifyGapResponse
from app.papers.models import PaperMetadata

GAP_TITLE = "No LLM used for literature review"


class FakeMessage:
    def __init__(self, args):
        self.tool_calls = [{"args": args}]


class SeqModel:
    """Fake LangChain model: pops canned tool-call args from a shared iterator."""

    def __init__(self, responses_iter):
        self.responses = responses_iter

    def bind_tools(self, tools, tool_choice):
        return self

    async def ainvoke(self, messages):
        return FakeMessage(next(self.responses))


class FakeOpenAlex:
    def __init__(self, results):
        self.results = results
        self.queries = []

    async def search(self, query, per_page=0, page=1):
        self.queries.append(query)
        return list(self.results)


def gap_req():
    return VerifyGapRequest(
        gap=GapInput(title=GAP_TITLE, description="studies lack automation"),
        gap_evidence=[GapEvidenceInput(text="authors say manual review dominates", paper_title="Smith 2020")],
        profile_summary="LLM assistants for literature screening",
    )


def paper(**kw):
    base = dict(
        source_provider="openalex", external_id="W1", title="LLM screening of reviews",
        abstract_text="We automate literature screening with an LLM, cutting human effort.",
        doi="10.1/x", publication_year=2024,
    )
    base.update(kw)
    return PaperMetadata(**base)


def run(responses, results):
    req = gap_req()
    it = iter(responses)
    return asyncio.run(svc.verify_gap(
        req, model_factory=lambda **kw: SeqModel(it), searcher=FakeOpenAlex(results)))


def test_full_pipeline_maps_and_hardens_output():
    results = [paper(), paper(title="Another work", doi=None, external_id="W2")]
    responses = [
        {"queries": [{"query": "llm literature screening", "purpose": "challenge gap"}]},
        {"stance": "CONTRADICTING", "claim": "LLM cuts effort", "quote": "We automate literature screening with an LLM", "confidence": 0.9},
        {"stance": "CONTRADICTING", "claim": "LLM cuts effort", "quote": "We automate literature screening with an LLM", "confidence": 0.9},
        {"verdict": "CONTRADICTED", "reasoning_summary": "automation exists",
         "insufficient_evidence": False, "known_limitations": ["abstracts only"]},
        {"directions": [{"title": "Benchmark LLM screening", "research_question": "Can LLMs match humans?",
                         "novelty": {"value": 4, "rationale": "r"}, "feasibility": {"value": 3},
                         "impact": {"value": 5}}]},
    ]
    res: VerifyGapResponse = run(responses, results)
    assert res.queries[0].query == "llm literature screening"
    assert len(res.papers) == 2
    assert res.papers[0].stance == "CONTRADICTING"
    # verbatim quote survives
    assert res.papers[0].quote and "automate" in res.papers[0].quote
    assert res.verdict == "CONTRADICTED"
    assert not res.insufficient_evidence
    assert len(res.directions) == 1 and res.directions[0].novelty.value == 4
    assert 1 <= res.directions[0].impact.value <= 5


def test_fabricated_quote_is_dropped():
    responses = [
        {"queries": [{"query": "q"}]},
        {"stance": "CONTRADICTING", "claim": "c", "quote": "Totally fabricated sentence in another paper.", "confidence": 0.9},
        {"verdict": "CONTRADICTED", "reasoning_summary": "ok", "insufficient_evidence": False, "known_limitations": []},
        {"directions": []},
    ]
    res = run(responses, [paper()])
    # fabricated quote must never reach the report, even though the stance stays
    assert res.papers[0].quote is None


def test_metadata_only_paper_cannot_take_a_stance():
    responses = [
        {"queries": [{"query": "q"}]},
        {"stance": "CONTRADICTING", "claim": "c", "quote": None, "confidence": 0.9},
        {"verdict": "EVIDENCE_SUPPORTED", "reasoning_summary": "ok", "insufficient_evidence": False, "known_limitations": []},
        {"directions": []},
    ]
    res = run(responses, [paper(abstract_text=None)])
    # with no abstract the classifier must not drive the verdict
    assert res.papers[0].stance == "CONTEXTUAL" and res.papers[0].confidence == 0
    assert res.insufficient_evidence


def test_no_search_results_stays_insufficient():
    res = run([{"queries": [{"query": "q"}]}], [])
    assert res.insufficient_evidence and res.stop_reason == "NO_SEARCH_RESULTS"
    assert res.papers == []


def test_insufficient_first_round_triggers_second_search():
    w1 = paper()
    w3 = paper(title="External validation study", doi="10.2/y", external_id="W3",
               abstract_text="We externally validate screening classifiers on an independent corpus.")

    class QueryAwareSearcher:
        def __init__(self, by_query): self.by_query = by_query
        async def search(self, query, per_page=0, page=1): return list(self.by_query.get(query, []))

    searcher = QueryAwareSearcher({"q1": [w1], "external validation": [w3]})
    responses = [
        {"queries": [{"query": "q1"}]},  # round 1 plan
        {"stance": "CONTEXTUAL", "claim": "unrelated", "quote": None, "confidence": 0.2},
        {"verdict": "NEEDS_REVIEW", "reasoning_summary": "thin evidence",
         "insufficient_evidence": True, "known_limitations": ["abstracts only"]},
        {"queries": [{"query": "external validation"}]},  # round 2 plan
        {"stance": "CONTRADICTING", "claim": "external validation exists",
         "quote": "We externally validate screening classifiers", "confidence": 0.9},
        {"verdict": "CONTRADICTED", "reasoning_summary": "validation found",
         "insufficient_evidence": False, "known_limitations": []},
        {"directions": []},
    ]
    req = gap_req()
    it = iter(responses)
    res = asyncio.run(svc.verify_gap(
        req, model_factory=lambda **kw: SeqModel(it), searcher=searcher))
    assert res.iterations == 2
    assert res.verdict == "CONTRADICTED"
    assert not res.insufficient_evidence
    assert len(res.queries) == 2


def test_dedupe():
    a = paper()
    b = paper(title="  LLM screening of reviews  ")  # same title, no doi
    assert len(svc._dedupe([a, b])) == 1
