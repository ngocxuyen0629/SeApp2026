"""Offline unit tests for the M6 gap verification pipeline (fake LLM + fake OpenAlex)."""

import asyncio
import re

import httpx
import pytest

from app.directions import service as svc
from app.directions.schemas import ExistingDirection, GapInput, GapEvidenceInput, QueryItem, VerifyGapRequest, VerifyGapResponse
from app.papers.schemas import PaperMetadata
from processed_pdf import PdfText
from processed_pdf.ar5iv import HtmlDocument, HtmlSection

GAP_TITLE = "No LLM used for literature review"
PROJECT_EXCERPT = "authors say manual review dominates"
PROJECT_FINDING = "The project excerpt says that manual review dominates."


class FakeMessage:
    def __init__(self, args):
        self.tool_calls = [{"args": args}]


class SeqModel:
    """Fake LangChain model: pops canned tool-call args from a shared iterator."""

    def __init__(self, responses_iter, *, cite_project_excerpt=True):
        self.responses = responses_iter
        self.cite_project_excerpt = cite_project_excerpt

    def bind_tools(self, tools, tool_choice):
        return self

    async def ainvoke(self, messages):
        response = next(self.responses)
        if (self.cite_project_excerpt and "verdict" in response and "citation_anchors" not in response
                and any(f"E1 Smith 2020: {PROJECT_EXCERPT}" in message.content for message in messages)):
            response = {**response, "known_limitations": [*(response.get("known_limitations") or []), PROJECT_FINDING],
                        "citation_anchors": [{"text": PROJECT_FINDING, "evidence_ids": ["E1"]}]}
        if (self.cite_project_excerpt and "directions" in response
                and any(f"E1 Smith 2020: {PROJECT_EXCERPT}" in message.content for message in messages)):
            response = {**response, "directions": [
                d if "citation_anchors" in d else {
                    **d, "rationale": f"{d.get('rationale', '')} {PROJECT_FINDING}".strip(),
                    "citation_anchors": [{"text": PROJECT_FINDING, "evidence_ids": ["E1"]}],
                } for d in response["directions"]]}
        return FakeMessage(response)


class FakeOpenAlex:
    def __init__(self, results, exact=None):
        self.results = results
        self.exact = exact
        self.queries = []
        self.lookups = []

    async def search(self, query, per_page=0, page=1):
        self.queries.append(query)
        return list(self.results)

    async def get(self, identifier):
        self.lookups.append(identifier)
        if isinstance(self.exact, Exception):
            raise self.exact
        return self.exact


def gap_req():
    return VerifyGapRequest(
        gap=GapInput(title=GAP_TITLE, description="studies lack automation"),
        gap_evidence=[
            GapEvidenceInput(text=PROJECT_EXCERPT, paper_title="Smith 2020", evidence_id="saved-excerpt"),
            GapEvidenceInput(text="unverified project note"),
        ],
        profile_summary="LLM assistants for literature screening",
    )


def test_verification_reports_real_classification_phase():
    phases = []
    engine = svc.VerificationEngine(None, None, phases.append)
    asyncio.run(engine.classify({"req": gap_req(), "matches": []}))
    assert phases == ["classifying"]


def paper(**kw):
    base = dict(
        source_provider="openalex", external_id="W1", title="LLM screening of reviews",
        abstract_text="We automate literature screening with an LLM, cutting human effort.",
        doi="10.1/x", publication_year=2024,
    )
    base.update(kw)
    return PaperMetadata(**base)


@pytest.mark.parametrize("repair_succeeds", [True, False])
def test_verification_graph_retries_missing_citation_once(repair_succeeds, caplog):
    report = {"verdict": "NEEDS_REVIEW", "reasoning_summary": "More evidence is needed."}
    repaired = {**report, "known_limitations": [PROJECT_FINDING], "citation_anchors": [
        {"text": PROJECT_FINDING, "evidence_ids": ["E1"] if repair_succeeds else ["E99"]},
    ]}
    responses = iter([
        {"queries": [{"query": "screening"}]},
        {"stance": "CONTEXTUAL", "claim": "", "quote": None, "confidence": 0},
        report, repaired, {"directions": []},
    ])
    phases = []
    run = svc.verify_gap(gap_req(), model_factory=lambda **_: SeqModel(responses, cite_project_excerpt=False),
                         searcher=FakeOpenAlex([paper()]), progress=phases.append)
    if repair_succeeds:
        result = asyncio.run(run)
        assert [anchor.text for anchor in result.citation_anchors] == [PROJECT_FINDING]
    else:
        with pytest.raises(svc.VerificationError) as exc:
            asyncio.run(run)
        assert exc.value.code == "M6_CITATION_REQUIRED"
    assert phases.count("guard_verification_citations") == 2
    if repair_succeeds:
        assert phases.index("guard_verification_citations") < phases.index("repair_verification_citations")
        assert phases.index("repair_verification_citations") < phases.index("directions")
    assert "code=M6_CITATION_REQUIRED attempt=1" in caplog.text


def test_citation_repair_keeps_accepted_scope_on_the_same_evidence():
    quote = paper().abstract_text
    report = {"verdict": "EVIDENCE_SUPPORTED", "reasoning_summary": quote}
    responses = iter([
        {"queries": [{"query": "screening"}]},
        {"stance": "SUPPORTING", "claim": quote, "quote": quote, "confidence": 90},
        report,
        scope_match(quote),
        {**report, "citation_anchors": [{"text": quote, "evidence_ids": ["P1"]}]},
        {"directions": []},
    ])
    phases = []
    result = asyncio.run(svc.verify_gap(
        gap_req(), model_factory=lambda **_: SeqModel(responses, cite_project_excerpt=False),
        searcher=FakeOpenAlex([paper()]), progress=phases.append,
    ))
    assert result.verdict == "EVIDENCE_SUPPORTED"
    assert result.citation_anchors[0].evidence_ids == ["P1"]
    assert phases.count("repair_verification_citations") == phases.count("check_verification_scope") == 1


@pytest.mark.parametrize("repair_result", ["valid", "invalid", "omitted", "malformed"])
def test_direction_guard_repairs_only_failed_proposals(repair_result, caplog):
    anchor = {"text": PROJECT_FINDING, "evidence_ids": ["E1"]}
    direction = {
        "title": "Review replication", "research_question": "What has been replicated?", "rationale": PROJECT_FINDING,
        "citation_anchors": [
            {**anchor, "evidence_ids": ["E99"]},
            {**anchor, "text": "A sentence absent from the proposal."},
            {"text": PROJECT_FINDING},
        ],
    }
    valid = {**direction, "title": "Compare pilot designs", "method": "Collect pilot protocols.",
             "citation_anchors": [anchor]}
    repaired = {**direction, "repair_index": 0, "citation_anchors": [anchor]}
    if repair_result == "invalid":
        repaired["citation_anchors"] = [{**anchor, "evidence_ids": ["E99"]}]
    if repair_result == "malformed":
        repaired["repair_index"] = 1  # the already-valid direction is not a repair target
    responses = iter([
        {"queries": [{"query": "screening"}]},
        {"directions": [direction, valid]},
        {"directions": [] if repair_result == "omitted" else [repaired]},
    ])
    calls = []

    class CapturingModel(SeqModel):
        async def ainvoke(self, messages):
            calls.append([message.content for message in messages])
            return await super().ainvoke(messages)

    phases = []
    result = asyncio.run(svc.verify_gap(
        gap_req(), model_factory=lambda **_: CapturingModel(responses, cite_project_excerpt=False),
        searcher=FakeOpenAlex([]), progress=phases.append))
    assert phases.count("guard_direction_citations") == 2
    _, generation, repair = calls
    assert repair[0] == generation[0]
    assert direction["title"] in repair[1]
    assert valid["title"] not in repair[1]
    assert f"citation_anchors[0].evidence_ids ['E99'] contains no allowed excerpt ID for text {PROJECT_FINDING!r}" in repair[1]
    assert "A sentence absent from the proposal.' occurs 0 times" in repair[1]
    assert "citation_anchors[2] requires nonblank text and a list of evidence_ids" in repair[1]
    assert f"E1 Smith 2020: {PROJECT_EXCERPT}" in repair[1]
    assert result.directions[-1].title == valid["title"]
    assert result.directions[-1].method == valid["method"]
    assert result.directions[-1].citation_anchors[0].evidence_ids == ["E1"]
    assert "code=DIRECTION_CITATION_REQUIRED attempt=1 indexes=[0]" in caplog.text
    assert [d.title for d in result.directions] == (
        [direction["title"], valid["title"]] if repair_result == "valid" else [valid["title"]]
    )
    assert any("omitted" in item for item in result.known_limitations) == (repair_result != "valid")


def run(responses, results):
    req = gap_req()
    it = iter(responses)
    return asyncio.run(svc.verify_gap(
        req, model_factory=lambda **kw: SeqModel(it), searcher=FakeOpenAlex(results)))


def scope_match(quote, source_id="P1"):
    return {"source_id": source_id, "searchable": False,
            "conditions": [{"condition": "study matches the gap", "status": "MATCH", "evidence": quote}]}


@pytest.mark.parametrize("case", ["matched", "insufficient", "unavailable", "html_timeout", "both_insufficient"])
def test_m6_checks_ar5iv_first_then_falls_back_to_pdf(monkeypatch, case):
    source = paper(doi="10.48550/arxiv.2105.15203")
    req = gap_req()
    quote = "We automate literature screening with an LLM."
    section_url = "https://ar5iv.labs.arxiv.org/html/2105.15203#S4.SS1"
    pdf_url = "https://arxiv.org/pdf/2105.15203"
    calls = []

    async def html(*args):
        calls.append("html")
        if case == "html_timeout":
            raise TimeoutError
        if case != "unavailable":
            return HtmlDocument([HtmlSection("HTML · 4.1 Methods", section_url, quote)], pdf_url)

    async def pdf(*args, **kwargs):
        calls.append("pdf")
        if case == "both_insufficient":
            return None
        return PdfText(f"{source.title}\n{quote}", [source.title, quote])

    decisive = {"verdict": "CONTRADICTED", "reasoning_summary": quote}
    responses = [
        {"queries": [{"query": "screening"}]},
        {"stance": "CONTEXTUAL", "claim": "", "quote": None, "confidence": 0},
        {"verdict": "NEEDS_REVIEW", "reasoning_summary": "details needed", "pdf_candidate_id": "P1"},
    ]
    if case not in ("unavailable", "html_timeout"):
        responses += [
            {"passage": 1, "stance": "CONTRADICTING", "quote": quote}, decisive.copy(),
            scope_match(quote if case == "matched" else "Unverified additional condition."),
        ]
    if case in ("unavailable", "html_timeout", "insufficient"):
        responses += [{"passage": 2, "stance": "CONTRADICTING", "quote": quote}, decisive.copy(), scope_match(quote)]
    responses.append({"directions": []})
    monkeypatch.setattr(svc, "fetch_ar5iv", html)
    monkeypatch.setattr(svc, "fetch_full_text", pdf)
    output = iter(responses)
    result = asyncio.run(svc.verify_gap(req, model_factory=lambda **_: SeqModel(output), searcher=FakeOpenAlex([source])))
    cited = result.papers[0]
    if case == "matched":
        assert result.verdict == "CONTRADICTED" and cited.quote == quote
        assert calls == ["html"] and cited.pdf_page is None
        assert (cited.location, cited.section_url, cited.url) == ("HTML · 4.1 Methods", section_url, pdf_url)
    elif case == "both_insufficient":
        assert calls == ["html", "pdf"]
        assert result.verdict == "NEEDS_REVIEW" and cited.pdf_page is None
        assert any("ar5iv HTML did not provide enough" in x for x in result.known_limitations)
        assert any("PDF check did not provide enough" in x for x in result.known_limitations)
    else:
        assert result.verdict == "CONTRADICTED" and cited.quote == quote
        assert calls == ["html", "pdf"] and cited.pdf_page == 2 and cited.section_url is None


@pytest.mark.parametrize("verdict", ["CONTRADICTED", "NEEDS_REVIEW"])
def test_m6_resolves_explicit_doi_without_keyword_search_or_pdf(verdict):
    req = gap_req()
    req.gap.title = "The paper https://doi.org/10.18653/v1/N19-1423?ref=example does not use bidirectional pre-training."
    quote = "BERT uses bidirectional pre-training."
    source = paper(title="BERT", external_id="W2963341956", doi="10.18653/v1/N19-1423", abstract_text=quote)
    searcher = FakeOpenAlex([], exact=source)
    responses = [
        {"stance": "CONTRADICTING", "quote": quote, "claim": quote, "confidence": 1},
        {"verdict": verdict, "reasoning_summary": quote, "insufficient_evidence": verdict == "NEEDS_REVIEW"},
    ]
    if verdict == "CONTRADICTED":
        responses.append(scope_match(quote))
    responses.append({"directions": []})
    tools = iter(responses)
    result = asyncio.run(svc.verify_gap(req, searcher=searcher, model_factory=lambda **_: SeqModel(tools)))

    assert searcher.lookups == ["https://doi.org/10.18653/v1/n19-1423"]
    assert searcher.queries == []
    assert [q.query for q in result.queries] == ["doi:10.18653/v1/n19-1423"]
    assert [(p.external_id, p.pdf_page) for p in result.papers] == [("W2963341956", None)]
    assert result.verdict == verdict and result.iterations == 1


@pytest.mark.parametrize("lookup", [None, "wrong_doi", httpx.ConnectError("unavailable")])
def test_failed_exact_doi_lookup_searches_keywords_but_excludes_other_versions(lookup):
    req = gap_req()
    req.gap.description = "The subject is the paper with DOI 10.18653/v1/N19-1423."
    source = paper(title="BERT", external_id="W2963341956", doi="10.18653/v1/n19-1423")
    preprint = paper(title="BERT", external_id="W2896457183", doi="10.48550/arxiv.1810.04805")
    searcher = FakeOpenAlex([preprint, source], exact=preprint if lookup == "wrong_doi" else lookup)
    responses = iter([{"queries": [{"query": "BERT ACL", "purpose": "Find the ACL paper"}]}])
    engine = svc.VerificationEngine(lambda **_: SeqModel(responses), searcher)
    plan = asyncio.run(engine.plan({"req": req}))
    result = asyncio.run(engine.search({"req": req, **plan}))

    assert searcher.lookups == ["https://doi.org/10.18653/v1/n19-1423"]
    assert searcher.queries == ["BERT ACL"]
    assert [match[2] for match in result["matches"]] == [source]
    assert [q.query for q in result["queries"]] == ["doi:10.18653/v1/n19-1423", "BERT ACL"]


def test_synthesis_identifies_original_project_evidence_separately(monkeypatch):
    captured = []

    async def tool_call(_factory, _tool, _schema, prompt):
        captured.append(prompt)
        return {"verdict": "NEEDS_REVIEW", "reasoning_summary": "Insufficient new evidence"}

    monkeypatch.setattr(svc, "_tool_call", tool_call)
    asyncio.run(svc._synthesize(None, gap_req(), []))
    assert "E1 Smith 2020: authors say manual review dominates" in captured[0]
    assert "(context only) Source title unavailable: unverified project note" in captured[0]
    assert "already saved by the project" in captured[0]
    assert "found during verification" in captured[0]


def test_synthesis_passes_the_other_relevant_sentence_and_metadata_doi(monkeypatch):
    captured = []

    async def tool_call(_factory, _tool, _schema, prompt):
        captured.append(prompt)
        return {"verdict": "CONTRADICTED"}

    monkeypatch.setattr(svc, "_tool_call", tool_call)
    quote = "The classifier scores 76.5% top-1."
    found = svc.FoundPaper(provider="openalex", title="Example", doi="10.1000/paper",
                           stance="CONTRADICTING", quote=quote)
    asyncio.run(svc._synthesize(None, gap_req(), [found], [f"We evaluate on ImageNet. {quote}"]))
    assert "DOI from search metadata: 10.1000/paper" in captured[0]
    assert f"Context from the same source: We evaluate on ImageNet. {quote}" in captured[0]


def test_scope_excerpt_keeps_a_contiguous_passage_with_both_fragments():
    passage = "We evaluate on ImageNet.\nThe classifier scores 76.5% top-1."
    assert svc._scope_excerpt("Background. " + passage + " Further details.",
                              "The classifier scores 76.5% top-1.",
                               [{"evidence": "We evaluate on ImageNet."}]) == passage


def test_scope_downgrade_preserves_cited_original_study_findings(monkeypatch):
    original = "The original study reports that manual review dominates."
    broader = "The broader literature has resolved this gap."

    async def synthesize(*args):
        return {
            "verdict": "EVIDENCE_SUPPORTED", "reasoning_summary": f"{original} {broader}",
            "known_limitations": [], "citation_anchors": [
                {"text": original, "evidence_ids": ["E1"]},
                {"text": broader, "evidence_ids": ["P1"]},
            ],
        }

    async def reject_scope(*args):
        return {"accepted": False, "searchable": False, "conditions": []}

    monkeypatch.setattr(svc, "_synthesize", synthesize)
    monkeypatch.setattr(svc, "_check_scope", reject_scope)
    req = gap_req().model_copy(update={"discovery_questions": ["What did the original study report?"]})
    paper = svc.FoundPaper(provider="eval", title="Search result", stance="SUPPORTING", quote="An excerpt.")
    engine = svc.VerificationEngine(None, None)
    result = asyncio.run(engine._assess({"req": req, "matches": [("P1", None, None)], "classified": {"P1": paper}}))

    assert result["verdict"] == "NEEDS_REVIEW"
    assert original in result["reasoning"]
    assert broader not in result["reasoning"]
    assert [anchor.model_dump() for anchor in result["synthesis"]["citation_anchors"]] == [
        {"text": original, "evidence_ids": ["E1"]},
    ]


def test_full_pipeline_maps_and_hardens_output():
    results = [paper(), paper(title="Another work", doi=None, external_id="W2",
                              abstract_text="We automate literature screening with an LLM. Dataset P2 was excluded.")]
    responses = [
        {"queries": [{"query": "llm literature screening", "purpose": "challenge gap"}]},
        {"stance": "CONTRADICTING", "claim": "LLM cuts effort", "quote": "We automate literature screening with an LLM", "confidence": 0.9},
        {"stance": "CONTRADICTING", "claim": "LLM cuts effort", "quote": "We automate literature screening with an LLM", "confidence": 0.9},
        {"verdict": "CONTRADICTED", "reasoning_summary": "**P1 reports** that automation exists.",
         "insufficient_evidence": False,
         "known_limitations": ["[E1] studied manual review only. Dataset P2 was excluded."],
         "citation_anchors": [
             {"text": "**P1 reports** that automation exists.", "evidence_ids": ["P1", "P99", "E2", "P1"]},
             {"text": "[E1] studied manual review only.", "evidence_ids": ["E1"]},
             {"text": "A proposed experiment.", "evidence_ids": ["P2"]},
         ]},
        scope_match("automate literature screening with an LLM"),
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
    assert res.reasoning_summary == "**“LLM screening of reviews” reports** that automation exists."
    assert res.known_limitations == ["“Smith 2020” studied manual review only. Dataset P2 was excluded."]
    assert [(anchor.text, anchor.evidence_ids) for anchor in res.citation_anchors] == [
        (res.reasoning_summary, ["P1"]),
        ("“Smith 2020” studied manual review only.", ["E1"]),
    ]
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


def test_no_search_results_proposes_unverified_drafts_without_novelty():
    phases = []
    responses = iter([
        {"queries": [{"query": "q"}]},
        {"directions": [{"title": "Replication", "research_question": "Does it replicate?",
                         "novelty": {"value": 5}, "feasibility": {"value": 4}}]},
    ])
    res = asyncio.run(svc.verify_gap(gap_req(), model_factory=lambda **kw: SeqModel(responses),
                                    searcher=FakeOpenAlex([]), progress=phases.append))
    assert "classifying" not in phases
    assert "directions" in phases
    assert res.insufficient_evidence and res.stop_reason == "NO_SEARCH_RESULTS"
    assert res.verdict == "NEEDS_REVIEW"
    assert res.papers == []
    assert res.directions[0].novelty is None
    assert res.directions[0].feasibility.value == 4


def test_no_search_results_with_existing_drafts_skips_direction_generation():
    req = gap_req().model_copy(update={"has_direction_drafts": True})
    responses = iter([{"queries": [{"query": "q"}]}])
    phases = []
    res = asyncio.run(svc.verify_gap(req, model_factory=lambda **kw: SeqModel(responses),
                                    searcher=FakeOpenAlex([]), progress=phases.append))
    assert "classifying" not in phases
    assert "directions" not in phases
    assert res.stop_reason == "NO_SEARCH_RESULTS"
    assert res.directions == []


def test_direction_prompt_compares_saved_directions_and_accepts_no_new_ones(monkeypatch):
    prompts = []

    async def propose(model_factory, name, schema, prompt, **kwargs):
        prompts.append(prompt)
        return {"directions": []}

    monkeypatch.setattr(svc, "_tool_call", propose)
    req = gap_req()
    assert not asyncio.run(svc._directions(None, req, "NEEDS_REVIEW", ""))
    prior = ExistingDirection(title="Classroom pilot", research_question="What do pupils misunderstand?",
                              method="Collect pupil explanations.")
    req = req.model_copy(update={"existing_directions": [prior]})
    assert not asyncio.run(svc._directions(None, req, "NEEDS_REVIEW", ""))
    assert "Propose one to three" in prompts[0]
    assert prior.model_dump_json() in prompts[1]
    assert "Return an empty directions list" in prompts[1]


def test_direction_citations_require_saved_excerpts_and_matching_text(monkeypatch):
    async def propose(model_factory, name, schema, prompt, **kwargs):
        assert "P1" in prompt and "Teachers were interviewed." in prompt
        return {"directions": [{
            "title": "Assess pupils directly", "research_question": "How do pupils explain the concept?",
            "rationale": "The study interviewed teachers.",
            "method": "Ask pupils to explain the concept.",
            "citation_anchors": [
                {"text": "The study interviewed teachers.", "evidence_ids": ["P1", "P2", "P1"]},
                {"text": "The study assessed pupils directly.", "evidence_ids": ["P1"]},
            ],
        }]}

    monkeypatch.setattr(svc, "_tool_call", propose)
    sources = [svc.FoundPaper(provider="openalex", title="Classroom study", quote="Teachers were interviewed."),
               svc.FoundPaper(provider="openalex", title="No saved excerpt")]
    (proposal, errors), = asyncio.run(svc._directions(None, gap_req(), "NEEDS_REVIEW", "", papers=sources)).values()
    assert not errors
    assert [(anchor.text, anchor.evidence_ids) for anchor in proposal.citation_anchors] == [
        ("The study interviewed teachers.", ["P1"]),
    ]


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
        scope_match("externally validate", "P2"),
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


def test_scope_mismatch_reopens_search_with_the_missing_condition(monkeypatch):
    async def fail_if_pdf_is_fetched(*args, **kwargs):
        raise AssertionError("A known scope mismatch should go to new search, not the PDF")

    monkeypatch.setattr(svc, "fetch_full_text", fail_if_pdf_is_fetched)
    req = VerifyGapRequest(gap=GapInput(title="No zero-shot arithmetic reasoning", description="No worked examples"))
    few_shot = paper(abstract_text="We evaluate arithmetic reasoning with eight worked examples.")
    zero_shot = paper(doi=None, external_id="W2", title="Zero-shot arithmetic reasoning",
                      abstract_text="We evaluate arithmetic reasoning. The prompt contains no worked examples.")

    class Searcher:
        async def search(self, query, per_page):
            return [few_shot] if query == "arithmetic" else [zero_shot]

    prompts = []

    class Model(SeqModel):
        async def ainvoke(self, messages):
            prompts.append(messages[-1].content)
            return await super().ainvoke(messages)

    proposed = {"verdict": "CONTRADICTED", "reasoning_summary": "possible counterexample"}
    responses = iter([
        {"queries": [{"query": "arithmetic"}]},
        {"stance": "CONTRADICTING", "claim": "studied", "quote": few_shot.abstract_text, "confidence": 0.9},
        proposed.copy(),
        {"source_id": "P1", "searchable": True,
         "conditions": [{"condition": "no worked examples", "status": "MISMATCH", "evidence": "eight worked examples"}]},
        {"queries": [{"query": "zero-shot arithmetic"}]},
        {"stance": "CONTRADICTING", "claim": "studied", "quote": "We evaluate arithmetic reasoning.", "confidence": 0.9},
        {**proposed, "reasoning_summary": "The second study evaluates arithmetic reasoning.",
         "citation_anchors": [{"text": "The second study evaluates arithmetic reasoning.", "evidence_ids": ["P2"]}]},
        scope_match("The prompt contains no worked examples.", "P2"),
        {"directions": []},
    ])
    result = asyncio.run(svc.verify_gap(req, model_factory=lambda **kw: Model(responses), searcher=Searcher()))

    assert result.iterations == 2 and result.verdict == "CONTRADICTED"
    assert result.papers[1].quote == zero_shot.abstract_text
    assert "Previous queries (do not repeat): arithmetic" in prompts[4]
    assert "unresolved conditions: no worked examples" in prompts[4]


@pytest.mark.parametrize("check", [
    scope_match("made-up text"),
    scope_match("literature screening", "P99"),
    {"source_id": "P1", "conditions": [], "searchable": False},
    {"source_id": "P1", "searchable": False,
     "conditions": [{"condition": "supplement details", "status": "UNKNOWN", "evidence": None}]},
    {"source_id": "P1"},  # an invalid provider response cannot release the gate
])
def test_scope_gate_keeps_incomplete_or_ungrounded_checks_unverified(check, monkeypatch):
    async def missing_pdf(*args, **kwargs):
        return None

    monkeypatch.setattr(svc, "fetch_full_text", missing_pdf)
    result = run([
        {"queries": [{"query": "q"}]},
        {"stance": "CONTRADICTING", "claim": "automated", "quote": "literature screening", "confidence": 0.9},
        {"verdict": "CONTRADICTED", "reasoning_summary": "provisional verdict"},
        check,
        {"directions": []},
    ], [paper()])

    assert result.verdict == "NEEDS_REVIEW" and result.insufficient_evidence
    assert result.iterations == 1
    assert "provisional verdict" not in result.reasoning_summary


@pytest.mark.parametrize("reported_page", [None, 1, 2])
def test_pdf_fallback_requires_a_verbatim_quote_on_the_reported_page(reported_page, monkeypatch):
    from processed_pdf import PdfText

    source = paper()
    quote = "We automate literature screening with an LLM in the same controlled workflow."
    pages = [f"{source.title}\nIntroduction", f"Methods\n{quote}"]
    downloads = []

    async def fetch(doi, url, *, title, native_pages_only, landing_pdf_timeout, raise_on_timeout, progress):
        assert landing_pdf_timeout > 8 and raise_on_timeout
        downloads.append((doi, title, native_pages_only))
        if reported_page is None:
            raise svc.PdfFetchTimeout()
        return PdfText("\n".join(pages), pages)

    monkeypatch.setattr(svc, "fetch_full_text", fetch)
    responses = [
        {"queries": [{"query": "screening automation"}]},
        {"stance": "CONTEXTUAL", "claim": "related work", "quote": "literature screening", "confidence": .1},
        {"verdict": "NEEDS_REVIEW", "reasoning_summary": "details missing", "pdf_candidate_id": "P1",
         "insufficient_evidence": reported_page != 2},
    ]
    if reported_page is not None:
        responses.append({"passage": reported_page, "stance": "CONTRADICTING", "quote": quote})
    if reported_page == 2:
        responses += [
            {"verdict": "CONTRADICTED", "reasoning_summary": "confirmed in methods"},
            scope_match(quote),
        ]
    else:
        responses += [
            {"queries": [{"query": "screening automation methods"}]},
            {"verdict": "NEEDS_REVIEW", "reasoning_summary": "still missing", "pdf_candidate_id": "P1"},
        ]
    responses.append({"directions": []})
    result = run(responses, [source])

    assert downloads == [(source.doi, source.title, True)]
    if reported_page == 2:
        assert result.verdict == "CONTRADICTED"
        assert result.papers[0].pdf_page == 2
        assert result.papers[0].quote == quote
        assert result.papers[0].claim == quote
    else:
        assert result.verdict == "NEEDS_REVIEW"
        assert result.papers[0].pdf_page is None
        assert result.iterations == 2
        diagnostic = "PDF retrieval timed out" if reported_page is None else "targeted PDF check"
        assert any(diagnostic in item for item in result.known_limitations)


@pytest.mark.parametrize("source_type", ["html", "pdf"])
@pytest.mark.parametrize("wrong_passage", [False, True])
def test_full_text_ranks_late_evidence_chunks_and_keeps_source_location(monkeypatch, source_type, wrong_passage):
    source = svc.FoundPaper(provider="openalex", title="LLM screening of reviews")
    quote = "We report semantic segmentation results on Cityscapes."
    long_section = "Cityscapes background.\n\n" + ("Unrelated background material.\n\n" * 200) + quote
    texts = [source.title] + ["Other background."] * 7 + [long_section]
    url = "https://arxiv.org/pdf/2105.15203"
    section_url = "https://ar5iv.labs.arxiv.org/html/2105.15203#results"

    async def read(_factory, _tool, schema, prompt):
        assert "passage" in schema["properties"]
        passages = re.findall(r"^Passage (\d+) \(([^\n]+)\):\n(.*?)(?=^Passage \d+ \(|\n\n(?:Return|Find) |\Z)",
                              prompt, re.M | re.S)
        assert len(passages) == 6
        assert all(len(text.rstrip("\n")) <= 5000 for _, _, text in passages)
        passage, location, _ = next(row for row in passages if quote in row[2])
        assert location == ("section 9: Results" if source_type == "html" else "PDF page 9")
        if wrong_passage:
            passage = next(number for number, label, text in passages if label == location and quote not in text)
        return {"passage": int(passage), "stance": "CONTRADICTING", "quote": quote}

    monkeypatch.setattr(svc, "_tool_call", read)
    if source_type == "html":
        sections = [HtmlSection("Background", None, text) for text in texts[:-1]]
        sections.append(HtmlSection("Results", section_url, long_section))
        result = asyncio.run(svc._check_html(
            None, gap_req(), source, "semantic segmentation Cityscapes", HtmlDocument(sections, url),
        ))
    else:
        async def fetch(*args, **kwargs):
            return PdfText("\n".join(texts), texts)
        monkeypatch.setattr(svc, "fetch_full_text", fetch)
        result = asyncio.run(svc._check_pdf(
            None, gap_req(), source, "semantic segmentation Cityscapes",
        ))
    if wrong_passage:
        assert result is None
        return
    checked, passage = result
    if source_type == "html":
        assert (checked.location, checked.section_url, checked.url) == ("Results", section_url, url)
    else:
        assert checked.pdf_page == 9
    assert checked.quote == quote and quote in passage


def test_scope_gate_uses_full_abstract_without_combining_papers():
    first = svc.FoundPaper(provider="test", title="First", stance="CONTRADICTING", quote="We use a Transformer.")
    second = svc.FoundPaper(provider="test", title="Second", stance="CONTRADICTING", quote="We evaluate on validation.")
    check = {
        "source_id": "P1", "searchable": True,
        "conditions": [
            {"condition": "Transformer", "status": "MATCH", "evidence": first.quote},
            {"condition": "validation split", "status": "MATCH", "evidence": second.quote},
        ],
    }
    for first_abstract, accepted in ((first.quote, False), (f"{first.quote} {second.quote}", True)):
        model = SeqModel(iter([{
            **check, "conditions": [condition.copy() for condition in check["conditions"]],
        }]))
        result = asyncio.run(svc._check_scope(
            lambda **_: model, gap_req(), [(first, first_abstract), (second, second.quote)], "CONTRADICTED"))
        assert result["accepted"] is accepted


def test_scope_uses_exact_metadata_doi_and_excludes_same_title_preprint(monkeypatch):
    req = gap_req()
    req.gap.title = "Paper 10.18653/v1/N19-1423 does not use bidirectional pre-training."
    correct = svc.FoundPaper(provider="openalex", title="BERT", doi="10.18653/v1/n19-1423",
                             stance="CONTRADICTING", quote="We use bidirectional pre-training.")
    preprint = correct.model_copy(update={"doi": "10.48550/arxiv.1810.04805", "quote": "Preprint-only text."})
    prompts = []

    async def tool_call(_factory, _tool, _schema, prompt):
        prompts.append(prompt)
        return scope_match(correct.quote, "P2")

    monkeypatch.setattr(svc, "_tool_call", tool_call)
    result = asyncio.run(svc._check_scope(None, req, [(preprint, None), (correct, None)], "CONTRADICTED"))
    assert result["accepted"]
    assert "exact DOI 10.18653/v1/n19-1423 in search metadata" in prompts[0]
    assert preprint.quote not in prompts[0]
    assert not asyncio.run(svc._check_scope(None, req, [(preprint, None)], "CONTRADICTED"))["accepted"]
    assert len(prompts) == 1


def test_search_balances_queries_and_reserves_slots_for_second_round():
    batches = {
        query: [paper(doi=None, external_id=f"{query}-{rank}", title=f"{query} paper {rank}") for rank in range(1, 7)]
        for query in ("first", "second", "third", "follow-up")
    }
    batches["second"][0] = batches["first"][0]
    batches["follow-up"][0] = paper(external_id="different-id", title=" FIRST paper 1 ", doi="10.1000/reprint")

    class Searcher:
        async def search(self, query, per_page):
            return batches[query]

    contextual = {"stance": "CONTEXTUAL", "claim": "", "quote": None, "confidence": 0}
    responses = iter([
        {"queries": [{"query": q} for q in ("first", "second", "third")]},
        *[contextual] * 6,
        {"verdict": "NEEDS_REVIEW", "reasoning_summary": "thin evidence", "insufficient_evidence": True},
        {"queries": [{"query": "follow-up"}]},
        *[contextual] * 2,
        {"verdict": "NEEDS_REVIEW", "reasoning_summary": "still thin"},
        {"directions": []},
    ])
    result = asyncio.run(svc.verify_gap(
        gap_req(), model_factory=lambda **kw: SeqModel(responses), searcher=Searcher()))

    assert result.iterations == 2
    assert [p.external_id for p in result.papers] == [
        "first-1", "third-1", "first-2", "second-2", "third-2", "first-3",
        "follow-up-2", "follow-up-3",
    ]


def test_parallel_openalex_limits_concurrency_and_preserves_query_order(monkeypatch):
    monkeypatch.setattr(svc.settings, "m6_parallel_openalex_enabled", True)

    async def run():
        active = 0
        peak = 0
        started = []
        completed = []
        group_started = asyncio.Event()
        second_done = asyncio.Event()

        class Searcher:
            async def search(self, query, per_page):
                nonlocal active, peak
                active += 1
                peak = max(peak, active)
                started.append(query)
                if len(started) == 3:
                    group_started.set()
                try:
                    await group_started.wait()
                    if query == "first":
                        await second_done.wait()
                    elif query == "second":
                        second_done.set()
                    elif query == "failed":
                        raise ValueError("non-retryable")
                    completed.append(query)
                    return [paper(doi=None, external_id=query, title=f"{query} paper")]
                finally:
                    active -= 1

        queries = [QueryItem(query=query) for query in ("first", "second", "failed", "last")]
        result = await asyncio.wait_for(svc.VerificationEngine(None, Searcher()).search({
            "req": gap_req(), "rounds": 1, "queries": queries, "round_queries": queries,
        }), timeout=2)
        assert peak == 3
        assert completed.index("second") < completed.index("first")
        assert [match[1].query for match in result["matches"]] == ["first", "second", "last"]
        assert queries[2].purpose == "Search unavailable for this query"
        assert result["limitations"] == ["Some paper searches failed; evidence coverage is incomplete"]

    asyncio.run(run())


def test_same_title_uses_one_source_and_prefers_publisher_across_queries():
    preprint = paper(title="SimCLR: A Framework", external_id="W1", doi="10.48550/arxiv.2002.05709",
                     authors=["A"], source_url="https://arxiv.org/abs/2002.05709")
    published = paper(title="  simclr: a framework ", external_id="W2", doi=None,
                      authors=["B"], source_url="https://proceedings.mlr.press/article")

    class Searcher:
        async def search(self, query, per_page):
            return [preprint if query == "first" else published]

    contextual = {"stance": "CONTEXTUAL", "claim": "", "quote": None, "confidence": 0}
    responses = iter([
        {"queries": [{"query": q} for q in ("first", "second")]},
        contextual,
        {"verdict": "NEEDS_REVIEW", "reasoning_summary": "thin evidence"},
        {"directions": []},
    ])
    result = asyncio.run(svc.verify_gap(
        gap_req(), model_factory=lambda **kw: SeqModel(responses), searcher=Searcher()))
    assert [p.external_id for p in result.papers] == ["W2"]


def test_distinct_full_titles_and_empty_titles_are_not_grouped():
    candidates = [paper(title=title, external_id=f"W{i}", doi=None)
                  for i, title in enumerate(("Method: Part One", "Method: Part Two", None, ""), 1)]
    engine = svc.VerificationEngine(None, FakeOpenAlex(candidates))
    result = asyncio.run(engine.search({
        "req": gap_req(), "rounds": 1, "round_queries": [svc.QueryItem(query="method")],
    }))
    assert [record.external_id for _, _, record in result["matches"]] == ["W1", "W2", "W3", "W4"]


def test_absent_scores_stay_unknown():
    res = run([{'queries': [{'query': 'q'}]}], [])
    assert res.novelty is None and res.feasibility is None and res.impact is None


def test_all_search_failures_are_not_empty_success(caplog):
    import pytest
    from fastapi import HTTPException
    class Broken:
        async def search(self, *args, **kwargs):
            raise ConnectionError('private-url-and-token')
    it = iter([{'queries': [{'query': 'q'}]}])
    with pytest.raises(HTTPException) as exc:
        asyncio.run(svc.verify_gap(gap_req(), model_factory=lambda **kw: SeqModel(it), searcher=Broken()))
    assert exc.value.status_code == 502
    assert 'private-url' not in str(exc.value.detail)
    assert 'stage=search' in caplog.text and 'type=ConnectionError' in caplog.text
    assert 'private' not in caplog.text


def test_all_classifications_fail_is_not_no_results():
    import pytest
    from fastapi import HTTPException
    class BrokenModel:
        def bind_tools(self, tools, tool_choice):
            self.name = tools[0]['function']['name']
            return self
        async def ainvoke(self, messages):
            if self.name == 'plan_verification_queries':
                return FakeMessage({'queries': [{'query': 'q'}]})
            raise ConnectionError('private-token')
    with pytest.raises(HTTPException) as exc:
        asyncio.run(svc.verify_gap(gap_req(), model_factory=lambda **kw: BrokenModel(), searcher=FakeOpenAlex([paper()])))
    assert exc.value.status_code == 502
    assert 'private-token' not in str(exc.value.detail)


def test_fabricated_quote_cannot_support_verdict():
    res = run([
        {'queries': [{'query': 'q'}]},
        {'stance': 'SUPPORTING', 'claim': 'c', 'quote': 'fabricated quote', 'confidence': .9},
        {'verdict': 'EVIDENCE_SUPPORTED', 'reasoning_summary': 'supported'},
        {'directions': []},
    ], [paper()])
    assert res.papers[0].stance == 'CONTEXTUAL'
    assert res.insufficient_evidence and res.verdict == 'NEEDS_REVIEW'


def test_deadline_cancels_hanging_provider():
    import pytest
    from fastapi import HTTPException
    cancelled = []
    class Hanging:
        def bind_tools(self, *args, **kw): return self
        async def ainvoke(self, *args):
            try: await asyncio.sleep(10)
            finally: cancelled.append(True)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(svc.verify_gap(gap_req(), model_factory=lambda **kw: Hanging(),
                                  searcher=FakeOpenAlex([]), timeout_seconds=.02))
    assert exc.value.status_code == 504
    assert cancelled


def test_invalid_structured_types_are_rejected():
    import pytest
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        run([{'queries': 'not-an-array'}], [])
    assert exc.value.status_code == 502

def test_partial_classification_failure_is_visible():
    responses = [
        {'queries': [{'query': 'q'}]},
        {'stance': 'CONTRADICTING', 'claim': 'c', 'quote': 'We automate literature screening with an LLM', 'confidence': .9},
        {'stance': 'WRONG', 'claim': 'c', 'confidence': .9},
        {'verdict': 'CONTRADICTED', 'reasoning_summary': 'ok'},
        scope_match("automate literature screening with an LLM"),
        {'directions': []},
    ]
    res = run(responses, [paper(), paper(title="Another screening study", doi='10.2/other', external_id='W2')])
    assert len(res.papers) == 1
    assert any('classification' in s.lower() for s in res.known_limitations)


def test_invalid_scores_and_truncation_are_provider_errors():
    import pytest
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        run([{'queries': [{'query': 'q'}]},
             {'stance': 'CONTRADICTING', 'claim': 'c', 'quote': 'We automate literature screening with an LLM', 'confidence': .9},
             {'verdict': 'CONTRADICTED', 'reasoning_summary': 'r', 'novelty': {'value': 99}}], [paper()])
    assert exc.value.status_code == 502
    class Truncated:
        def bind_tools(self, *a, **kw): return self
        async def ainvoke(self, *a):
            msg = FakeMessage({'queries': [{'query': 'q'}]})
            msg.response_metadata = {'finish_reason': 'length'}
            return msg
    with pytest.raises(HTTPException) as exc:
        asyncio.run(svc.verify_gap(gap_req(), model_factory=lambda **kw: Truncated(), searcher=FakeOpenAlex([])))
    assert exc.value.status_code == 502

def test_unknown_direction_scores_can_be_omitted_or_null():
    res = run([
        {'queries': [{'query': 'q'}]},
        {'stance': 'CONTEXTUAL', 'claim': 'context', 'quote': None, 'confidence': .1},
        {'verdict': 'NEEDS_REVIEW', 'reasoning_summary': 'uncertain', 'novelty': None},
        {'directions': [{'title': 'Candidate', 'research_question': 'Open question?', 'novelty': None}]},
    ], [paper()])
    assert res.novelty is None
    assert res.directions[0].novelty is None
    assert res.directions[0].feasibility is None
    assert res.directions[0].impact is None

def test_whitespace_quote_cannot_support_a_verdict():
    res = run([
        {'queries': [{'query': 'q'}]},
        {'stance': 'SUPPORTING', 'claim': 'c', 'quote': '   ', 'confidence': .9},
        {'verdict': 'EVIDENCE_SUPPORTED', 'reasoning_summary': 'r'},
        {'directions': []},
    ], [paper()])
    assert res.papers[0].quote is None
    assert res.papers[0].stance == 'CONTEXTUAL'
    assert res.verdict == 'NEEDS_REVIEW' and res.insufficient_evidence


def test_unknown_score_value_preserves_rationale_from_live_output():
    unknown = {'value': None, 'rationale': 'Novelty cannot be established from abstracts alone.'}
    result = run([
        {'queries': [{'query': 'q'}]},
        {'stance': 'CONTEXTUAL', 'claim': 'context', 'quote': None, 'confidence': .1},
        {'verdict': 'NEEDS_REVIEW', 'reasoning_summary': 'uncertain', 'novelty': unknown},
        {'directions': [{'title': 'Candidate', 'research_question': 'Open question?', 'novelty': unknown,
                        'feasibility': {'value': 4}, 'impact': {'value': 3}}]},
    ], [paper()])
    assert result.novelty.value is None
    assert result.novelty.rationale == unknown['rationale']
    assert result.directions[0].novelty.value is None
    assert result.directions[0].novelty.rationale == unknown['rationale']
    assert result.directions[0].feasibility.value == 4
    wire = result.model_dump(by_alias=True)
    assert wire['novelty'] == unknown
    assert wire['directions'][0]['novelty'] == unknown

def test_invalid_output_logs_tool_and_field_without_payload(caplog):
    import logging
    import pytest
    from fastapi import HTTPException
    it = iter([{'novelty': {'value': 'private-provider-payload', 'rationale': 'private-rationale'}}])
    with caplog.at_level(logging.WARNING), pytest.raises(HTTPException):
        asyncio.run(svc._tool_call(lambda **kw: SeqModel(it), 'synthesize_verification',
                    svc._schema({'novelty': svc.SCORE_SCHEMA}, ['novelty']), 'private prompt'))
    assert 'synthesize_verification' in caplog.text
    assert '$.novelty.value' in caplog.text
    assert 'private' not in caplog.text

def test_missing_or_truncated_tool_output_is_regenerated_once():
    from types import SimpleNamespace
    for first in [SimpleNamespace(tool_calls=[], response_metadata={}, content='private bad output'),
                  SimpleNamespace(tool_calls=[{'args': {'queries': []}}], response_metadata={'finish_reason': 'length'}, content='')]:
        calls = []
        class Model:
            def bind_tools(self, *a, **kw): return self
            async def ainvoke(self, messages):
                calls.append(messages)
                return first if len(calls) == 1 else FakeMessage({'queries': [{'query': 'valid query'}]})
        req = gap_req().model_copy(update={"has_direction_drafts": True})
        result = asyncio.run(svc.verify_gap(req, model_factory=lambda **kw: Model(), searcher=FakeOpenAlex([])))
        assert result.queries[0].query == 'valid query'
        assert len(calls) == 2
        assert 'private bad output' not in str(calls[1])


def test_missing_tool_retry_is_bounded_and_does_not_relax_validation():
    import pytest
    from types import SimpleNamespace
    for second in [SimpleNamespace(tool_calls=[], response_metadata={}), FakeMessage({'queries': 'not-an-array'})]:
        calls = []
        class Model:
            def bind_tools(self, *a, **kw): return self
            async def ainvoke(self, messages):
                calls.append(True)
                return SimpleNamespace(tool_calls=[], response_metadata={}) if len(calls) == 1 else second
        with pytest.raises(svc.VerificationError) as exc:
            asyncio.run(svc.verify_gap(gap_req(), model_factory=lambda **kw: Model(), searcher=FakeOpenAlex([])))
        assert exc.value.code == 'M6_INVALID_OUTPUT'
        assert len(calls) == 2


def test_total_deadline_also_cancels_the_recovery_call():
    import pytest
    from types import SimpleNamespace
    calls, cancelled = [], []
    class Model:
        def bind_tools(self, *a, **kw): return self
        async def ainvoke(self, messages):
            calls.append(True)
            if len(calls) == 1: return SimpleNamespace(tool_calls=[], response_metadata={})
            try: await asyncio.sleep(10)
            finally: cancelled.append(True)
    with pytest.raises(svc.VerificationError) as exc:
        asyncio.run(svc.verify_gap(gap_req(), model_factory=lambda **kw: Model(),
                                  searcher=FakeOpenAlex([]), timeout_seconds=.05))
    assert exc.value.code == 'M6_TIMEOUT'
    assert len(calls) == 2 and cancelled

def test_transient_connection_failure_recovers_within_same_two_attempt_budget():
    import httpx
    calls=[]
    class Model:
        def bind_tools(self,*a,**kw): return self
        async def ainvoke(self,*a):
            calls.append(True)
            if len(calls)==1:
                try: raise httpx.ConnectError('private gateway')
                except httpx.ConnectError as e: raise RuntimeError('wrapped transport failure') from e
            return FakeMessage({'queries':[{'query':'valid'}]})
    req = gap_req().model_copy(update={"has_direction_drafts": True})
    result=asyncio.run(svc.verify_gap(req,model_factory=lambda **kw:Model(),searcher=FakeOpenAlex([])))
    assert result.queries[0].query=='valid' and len(calls)==2


def test_transport_retries_are_bounded_and_auth_failures_are_not_retried():
    import httpx
    import pytest
    class Unauthorized(Exception): status_code=401
    for error,expected in [(httpx.ConnectError('private gateway'),2),(Unauthorized('private token'),1)]:
        calls=[]
        class Model:
            def bind_tools(self,*a,**kw): return self
            async def ainvoke(self,*a): calls.append(True); raise error
        with pytest.raises(svc.VerificationError) as exc:
            asyncio.run(svc.verify_gap(gap_req(),model_factory=lambda **kw:Model(),searcher=FakeOpenAlex([])))
        assert exc.value.code=='M6_PROVIDER_UNAVAILABLE'
        assert len(calls)==expected
        assert 'private' not in str(exc.value.detail)


def test_transient_search_failure_recovers_without_restarting_verification():
    import httpx
    calls = []
    class Search:
        async def search(self, query, **kw):
            calls.append(query)
            if len(calls) == 1: raise httpx.ConnectError('private search URL')
            return []
    responses = iter([{'queries': [{'query': 'q'}]}, {'directions': []}])
    result = asyncio.run(svc.verify_gap(gap_req(), model_factory=lambda **kw: SeqModel(responses), searcher=Search()))
    assert result.stop_reason == 'NO_SEARCH_RESULTS'
    assert calls == ['q', 'q']
    assert not any('failed' in item for item in result.known_limitations)


def test_search_recovery_is_bounded_and_permanent_http_errors_are_not_retried():
    import httpx
    import pytest
    request = httpx.Request('GET', 'https://private.invalid/')
    for status, expected in [(503, 2), (401, 1), (400, 1)]:
        calls = []
        class Search:
            async def search(self, query, **kw):
                calls.append(query)
                raise httpx.HTTPStatusError('private body', request=request,
                                            response=httpx.Response(status, request=request))
        responses = iter([{'queries': [{'query': 'q'}]}])
        with pytest.raises(svc.VerificationError) as exc:
            asyncio.run(svc.verify_gap(gap_req(), model_factory=lambda **kw: SeqModel(responses), searcher=Search()))
        assert exc.value.code == 'M6_PROVIDER_UNAVAILABLE'
        assert len(calls) == expected
        assert 'private' not in str(exc.value.detail)

@pytest.mark.parametrize("mode", ["rank", "fallback", "empty"])
def test_search_filters_top20_before_budget_and_respects_second_round(monkeypatch, mode):
    from pydantic import SecretStr
    monkeypatch.setattr(svc.settings, "m6_clef_classification_enabled", True)
    monkeypatch.setattr(svc.settings, "cloudflare_account_id", "test-account")
    monkeypatch.setattr(svc.settings, "cloudflare_api_token", SecretStr("test-token"))
    requested_depths = []
    filtered_ids = []

    class Searcher:
        async def search(self, query, per_page):
            requested_depths.append(per_page)
            return [paper(external_id=f"{query}{i}", doi=None, title=f"{query} {i}") for i in range(per_page)]

    async def relevance(req, candidates):
        filtered_ids.append([p.external_id for _, p in candidates])
        if mode == "fallback":
            return None
        return {key: ("OFF_TOPIC" if mode == "empty" else
                      "DIRECT" if p.external_id.endswith("19") else
                      "RELATED" if p.external_id.endswith("18") else "UNKNOWN")
                for key, p in candidates}

    monkeypatch.setattr(svc, "filter_papers_with_clef", relevance)
    engine = svc.VerificationEngine(None, Searcher())
    queries = [QueryItem(query="A"), QueryItem(query="B")]
    result = asyncio.run(engine.search({"req": gap_req(), "rounds": 1, "round_queries": queries}))
    assert requested_depths == [20, 20]
    assert len(filtered_ids[0]) == 40
    selected = [p.external_id for _, _, p in result["matches"]]
    if mode == "fallback":
        assert selected == ["A0", "B0", "A1", "B1", "A2", "B2"]
        assert any("filter was unavailable" in text for text in result["limitations"])
    elif mode == "empty":
        assert not selected
        assert result["no_matches_reason"] == svc.NO_RELEVANCE_REASON
        assert "Search candidates did not pass" in result["limitations"][0]
    else:
        assert selected == ["A19", "B19", "A18", "B18"]
        result2 = asyncio.run(engine.search({"req": gap_req(), **result, "rounds": 2, "round_queries": queries}))
        assert not set(selected).intersection(filtered_ids[1])
        assert [p.external_id for _, _, p in result2["matches"]] == selected


def test_all_candidates_filtered_preserves_unverified_result_and_skips_classify(monkeypatch):
    from pydantic import SecretStr
    monkeypatch.setattr(svc.settings, "m6_clef_classification_enabled", True)
    monkeypatch.setattr(svc.settings, "cloudflare_account_id", "test-account")
    monkeypatch.setattr(svc.settings, "cloudflare_api_token", SecretStr("test-token"))

    async def relevance(req, candidates):
        return {key: "OFF_TOPIC" for key, _ in candidates}

    monkeypatch.setattr(svc, "filter_papers_with_clef", relevance)
    req = gap_req().model_copy(update={"has_direction_drafts": True})
    phases = []
    responses = iter([{"queries": [{"query": "gap"}]}])
    result = asyncio.run(svc.verify_gap(req, model_factory=lambda **_: SeqModel(responses),
                                        searcher=FakeOpenAlex([paper()]), progress=phases.append))

    assert result.verdict == "NEEDS_REVIEW" and result.insufficient_evidence
    assert result.stop_reason == "NO_SEARCH_RESULTS"  # preserve the caller's draft-reuse handling
    assert result.reasoning_summary == svc.NO_RELEVANCE_REASON
    assert not result.papers and not result.directions
    assert "classifying" not in phases


def test_citation_repair_routes_through_synthesize_without_fulltext(monkeypatch):
    engine = svc.VerificationEngine(None, None)
    old_anchor = svc.CitationAnchor(text="Old sentence.", evidence_ids=["E1"])
    new_anchor = svc.CitationAnchor(text="New sentence.", evidence_ids=["E1"])
    async def assess(state):
        return {"verdict": "NEEDS_REVIEW", "insufficient": True, "reasoning": "Changed",
                "synthesis": {"citation_anchors": [new_anchor]}, "scope_check": None}
    async def synthesize(state):
        raise AssertionError("Citation-only repair must not retry full-text acquisition")
    monkeypatch.setattr(engine, "_assess", assess)
    monkeypatch.setattr(engine, "synthesize", synthesize)
    state = {"citation_repair": True, "verdict": "NEEDS_REVIEW", "insufficient": True,
             "reasoning": "Previous", "synthesis": {"citation_anchors": [old_anchor]},
             "direction_candidates": {0: "stale"}, "direction_repaired": True}
    assert engine.route_after_citations(state) == "synthesize"
    update = asyncio.run(engine.prepare_assessment(state))
    assert update["assessment"]["synthesis"]["citation_anchors"] == [new_anchor]
    assert update["direction_candidates"] is None and update["direction_repaired"] is False
    assert engine.route_after_synthesize({**state, **update}) == "guard_citations"
    final = asyncio.run(engine.finalize_verdict({**state, **update}))
    assert final["synthesis"]["citation_anchors"] == [new_anchor]
