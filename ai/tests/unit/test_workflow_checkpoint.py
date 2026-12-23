import asyncio
from typing import TypedDict
from uuid import uuid4

import pytest
from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from pydantic import BaseModel
from processed_pdf.ar5iv import HtmlDocument, HtmlSection

from app.analysis import key_findings, workflow as analysis
from app.analysis.schemas import AnalyzeRequest, AnalyzeResponse
from app.core.config import settings
from app.core.workflow_checkpoint import checkpoint_run, invoke_workflow
from app.directions import service as verification
from app.directions.schemas import GapInput, VerifyGapRequest
from app.gaps import workflow as gaps
from app.gaps.schemas import ComparisonResult, GenerateGapsRequest
from app.papers import benchmark_nodes, search_nodes, workflow as papers
from app.papers.schemas import ProfileSearchRequest


def test_failed_query_report_does_not_prevent_explicit_retry(resume, monkeypatch):
    import httpx

    from app.papers.query_attempts import finish_attempt, start_attempt

    calls = []

    async def scholar(query, *_args, **_kwargs):
        calls.append(query)
        attempt = start_attempt("semanticscholar", query)
        if len(calls) == 1:
            raise httpx.ConnectError("provider unavailable")
        paper = search_nodes._scholar._to_metadata({"paperId": "recovered", "title": "Recovered"})
        return finish_attempt(attempt, [paper])

    async def openalex(query, *_args, **_kwargs):
        start_attempt("openalex", query)
        raise httpx.ConnectError("fallback unavailable")

    monkeypatch.setattr(search_nodes._scholar, "search", scholar)
    monkeypatch.setattr(search_nodes._openalex, "search", openalex)
    request = ProfileSearchRequest(query="Decision models", queries=["Decision models"])
    failed = resume(papers.search_profile(request, include_attempts=True))
    assert failed.failed
    assert [attempt.status for attempt in failed.attempts] == ["error", "error"]

    recovered = resume(papers.search_profile(request, include_attempts=True))
    assert not recovered.failed
    assert [paper.external_id for paper in recovered.papers] == ["recovered"]
    assert calls == ["Decision models", "Decision models"]


class Request(BaseModel):
    text: str


class State(TypedDict, total=False):
    request: Request
    excerpt: str
    result: str


def test_durable_workflow_restarts_only_the_interrupted_node(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "workflow_checkpoint_dir", tmp_path)
    calls = []

    def graph():
        async def retrieve(state):
            calls.append("retrieve")
            return {"excerpt": state["request"].text.upper()}

        async def verify(state, runtime: Runtime[bool]):
            calls.append("verify")
            if runtime.context:
                raise ConnectionError("Provider disconnected")
            return {"result": f"{state['request'].text}: {state['excerpt']}"}

        return (StateGraph(State).add_node("retrieve", retrieve).add_node("verify", verify)
                .add_edge(START, "retrieve").add_edge("retrieve", "verify").add_edge("verify", END))

    run_id = uuid4()

    def run(text, interrupted=False, *, run=run_id):
        request = Request(text=text)
        with checkpoint_run(run):
            return asyncio.run(invoke_workflow(graph(), "test-v1", request, {"request": request}, context=interrupted))

    with pytest.raises(ConnectionError, match="Provider disconnected"):
        run("paper", interrupted=True)
    assert run("paper")["result"] == "paper: PAPER"
    assert run("paper")["result"] == "paper: PAPER"
    assert calls == ["retrieve", "verify", "verify"]
    assert run("new input")["result"] == "new input: NEW INPUT"
    assert run("paper", run=uuid4())["result"] == "paper: PAPER"
    assert calls[-4:] == ["retrieve", "verify", "retrieve", "verify"]


@pytest.fixture
def resume(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "workflow_checkpoint_dir", tmp_path)
    run_id = uuid4()

    def run(work):
        with checkpoint_run(run_id):
            return asyncio.run(work)

    return run


def test_m3_resume_keeps_the_planned_search(resume, monkeypatch):
    calls = []

    async def plan(*args, **kwargs):
        calls.append("plan")
        return [{"query": "benchmark"}]

    async def search(*args, **kwargs):
        calls.append("search")
        if calls.count("search") == 1:
            raise ConnectionError
        return []

    monkeypatch.setattr(search_nodes, "search_profiles", plan)
    monkeypatch.setattr(search_nodes, "_search_query", search)
    request = ProfileSearchRequest(query="benchmark", originalIdea="compare papers", fields={})
    with pytest.raises(ConnectionError):
        resume(papers.search_profile(request))
    assert resume(papers.search_profile(request)) == []
    assert calls == ["plan", "search", "search"]


def test_m3_resume_keeps_the_selected_benchmark(resume, monkeypatch):
    calls = []

    async def decide(*args, **kwargs):
        calls.append("model")
        if calls.count("model") == 1:
            return {"query": "Benchmark for urban segmentation"}
        return {"benchmarks": [{"name": "Cityscapes", "source": 0,
                                "quote": "Cityscapes evaluates urban segmentation.", "reason": "Matches the task"}]}

    async def search(_):
        return [{"url": "https://arxiv.org/abs/1604.01685", "title": "Cityscapes",
                 "content": "Cityscapes evaluates urban segmentation."}]

    async def origins(items):
        calls.append("origins")
        assert items[0].name == "Cityscapes"
        if calls.count("origins") == 1:
            raise ConnectionError

    monkeypatch.setattr(benchmark_nodes, "create_chat_model", lambda **_: object())
    monkeypatch.setattr(benchmark_nodes, "_decide", decide)
    monkeypatch.setattr(benchmark_nodes, "_search", search)
    monkeypatch.setattr(benchmark_nodes, "_find_origins", origins)
    profile = {"task": "Urban segmentation"}
    with pytest.raises(ConnectionError):
        resume(papers.suggest_benchmarks(profile))
    assert resume(papers.suggest_benchmarks(profile))[0].name == "Cityscapes"
    assert calls == ["model", "model", "origins", "origins"]


def test_m4_resume_reads_saved_html_with_a_new_progress_callback(resume, monkeypatch):
    calls = []

    async def lookup(*args):
        return None

    async def html(*args):
        calls.append("fetch")
        return HtmlDocument([HtmlSection("Results", "https://example.org/#results", "Exact result.")], "")

    async def extract(*args, **kwargs):
        calls.append("extract")
        if calls.count("extract") == 1:
            raise ConnectionError
        return {}

    def validate(raw, text, *, html, **kwargs):
        assert html.sections[0].text == text == "Exact result."
        return AnalyzeResponse(fields={}, confidence=0, scope="METADATA")

    monkeypatch.setattr(analysis, "lookup_document", lookup)
    monkeypatch.setattr(analysis, "fetch_ar5iv", html)
    monkeypatch.setattr(analysis.extraction, "extract_source", extract)
    monkeypatch.setattr(analysis.extraction, "validate_evidence", validate)
    request = AnalyzeRequest(title="Public study", abstract_text=None, allow_full_text=True)
    with pytest.raises(ConnectionError):
        resume(analysis.analyze_paper(request))
    phases = []
    assert resume(analysis.analyze_paper(request, phases.append)).scope == "METADATA"
    assert phases == ["extract_full_text", "validate_evidence", "metadata_only"]
    assert calls == ["fetch", "extract", "extract"]


def test_m4_resume_repairs_only_the_missing_key_findings_citation(resume, monkeypatch):
    calls = []
    sources = [key_findings.Source(label=f"E{i}", title=f"Study {i}", scope="ABSTRACT",
                                  field="Findings", value=f"Result {i}", quote=f"Paper reports result {i}.")
               for i in (1, 2)]
    request = key_findings.KeyFindingsRequest(sources=sources)

    async def summarize(_model, _prompt, request, *, missing_sources=None, covered_labels=None):
        calls.append(([source.label for source in request.sources],
                      [source.label for source in missing_sources] if missing_sources else [],
                      sorted(covered_labels) if covered_labels else []))
        if not missing_sources:
            return "Study one reports result 1 [E1]."
        if len(calls) == 2:
            raise ConnectionError
        return "Study two reports result 2 [E2]."

    monkeypatch.setattr(key_findings, "create_chat_model", lambda **_: object())
    monkeypatch.setattr(key_findings, "_summarize", summarize)
    with pytest.raises(ConnectionError):
        resume(key_findings.write_key_findings(request))
    summary = resume(key_findings.write_key_findings(request))
    assert "[E1]" in summary.analysis and "[E2]" in summary.analysis
    assert calls == [
        (["E1", "E2"], [], []),
        (["E1", "E2"], ["E2"], ["E1"]),
        (["E1", "E2"], ["E2"], ["E1"]),
    ]


def test_terminal_citation_error_allows_a_fresh_workflow_retry(resume, monkeypatch):
    calls = []
    request = key_findings.KeyFindingsRequest(sources=[
        key_findings.Source(label="E1", title="Study", scope="ABSTRACT",
                            field="Findings", value="Result", quote="The result was reported.")
    ])

    async def summarize(*_, **kwargs):
        calls.append("model")
        if len(calls) <= 2:
            return key_findings.NO_FINDINGS
        return "The result was reported [E1]."

    monkeypatch.setattr(key_findings, "create_chat_model", lambda **_: object())
    monkeypatch.setattr(key_findings, "_summarize", summarize)
    with pytest.raises(key_findings.MissingComparisonCitation):
        resume(key_findings.write_key_findings(request))
    assert resume(key_findings.write_key_findings(request)).analysis == "The result was reported [E1]."
    assert calls == ["model", "model", "model"]


def test_m5_resume_survives_a_new_backend_run_id(resume, monkeypatch):
    calls = []

    async def generate(state):
        calls.append("generate")
        return {"candidates": [], "llmCallCount": 1}

    async def compare(state):
        calls.append("compare")
        assert state["runtime"]["llmCallCount"] == 1
        if calls.count("compare") == 1:
            raise ConnectionError
        return {"comparison": ComparisonResult(candidates=[], decisions=[], retained_candidates=[], no_gap_reason="No candidates.")}

    monkeypatch.setattr(gaps.gap_nodes, "generate_candidates", generate)
    monkeypatch.setattr(gaps.gap_nodes, "compare_candidates", compare)
    request = GenerateGapsRequest.model_validate({
        "runId": str(uuid4()), "context": {"originalIdea": "M5 study", "profileMissing": True},
        "papers": [{"paperId": str(uuid4()), "title": "Study", "analysisId": str(uuid4()), "analysisVersion": 1,
                    "scope": "FULL_TEXT", "fields": {}, "evidence": [
                        {"evidenceId": str(uuid4()), "field": "methodology", "text": "Exact quote."}]}],
    })
    with pytest.raises(gaps.GapWorkflowFailure):
        resume(gaps.run_gap_workflow(request))
    result = resume(gaps.run_gap_workflow(request.model_copy(update={"run_id": uuid4()})))
    assert result.gaps == []
    assert [entry.node for entry in result.workflow_trace][:2] == ["generate_candidates", "compare_candidates"]
    assert calls == ["generate", "compare", "compare"]


def test_m6_resume_keeps_the_search_and_retries_directions(resume, monkeypatch):
    calls = []

    async def plan(*args):
        calls.append("plan")
        return {"queries": [], "rounds": 1}

    async def search(*args):
        calls.append("search")
        return {"matches": []}

    async def propose(*args):
        calls.append("directions")
        if calls.count("directions") == 1:
            raise ConnectionError
        return {}

    monkeypatch.setattr(verification.VerificationEngine, "plan", plan)
    monkeypatch.setattr(verification.VerificationEngine, "search", search)
    monkeypatch.setattr(verification.VerificationEngine, "propose_directions", propose)
    request = VerifyGapRequest(gap=GapInput(title="Audit a published result", description="Independent test"))
    with pytest.raises(ConnectionError):
        resume(verification.verify_gap(request, model_factory=object(), searcher=object()))
    report = resume(verification.verify_gap(request, model_factory=object(), searcher=object()))
    assert report.stop_reason == "NO_SEARCH_RESULTS"
    assert calls == ["plan", "search", "directions", "directions"]
