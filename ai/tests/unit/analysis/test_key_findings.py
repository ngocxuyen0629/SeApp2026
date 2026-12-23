import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.analysis import key_findings
from app.analysis.key_findings import NO_FINDINGS, cited_summary
from app.api.analysis import router


def test_summary_omits_uncited_claims_and_unknown_sources():
    quotes = {"E1": "This study used the dataset."}
    assert cited_summary(NO_FINDINGS, quotes) == NO_FINDINGS
    assert cited_summary("## Findings\n\nUncited claim.\n\nAnother claim [E3].", quotes) == NO_FINDINGS
    assert cited_summary("It used the dataset [E1].\n\nOne was better.", quotes) == "It used the dataset [E1]."
    with pytest.raises(ValueError):
        cited_summary("A link [here](https://example.org) [E1].", quotes)


def test_summary_keeps_cited_tables_and_latex_but_drops_unsupported_table_rows():
    quotes = {"E1": "Validation: 84.0% F1."}
    text = (
        "## Evaluation\n\n"
        r"The reported metric was $F_1$ [E1]." "\n\n"
        "| Split | Score |\n| --- | --- |\n"
        r"| Validation | $84.0\%$ [E1] |" "\n"
        "| Test | 96.0% [E1] |\n\n"
        "## Unsupported scores\n\n"
        "| Split | Score |\n| --- | --- |\n| Test | 91.0% [E1] |"
    )
    assert cited_summary(text, quotes) == text.split("\n| Test |", 1)[0]


def test_key_findings_endpoint_wraps_model_markdown_in_json(monkeypatch):
    insight = "- Both methods build a multiscale representation and use the same dataset; "
    context = "the first uses a hierarchical transformer and the second uses convolutional attention "
    summary = "## Methods\n\n" + "\n".join(insight + context * 2 + "[E1]" for _ in range(5))
    assert len(summary) > 900

    async def invoke(messages):
        assert "Return only the Markdown summary" in messages[0].content
        return SimpleNamespace(text=summary, response_metadata={})

    def factory(*, model, **_):
        assert model == "summary-model"
        return SimpleNamespace(ainvoke=invoke)

    monkeypatch.setattr(key_findings.settings, "m4_key_findings_llm_model", "summary-model")
    monkeypatch.setattr(key_findings, "create_chat_model", factory)
    app = FastAPI()
    app.include_router(router)
    request = {"sources": [
        {"label": "E1", "title": "A", "scope": "FULL_TEXT", "field": "methodology", "value": "", "quote": context},
    ]}
    with TestClient(app) as client:
        response = client.post("/api/v1/papers/key-findings", json=request)
        streamed = client.post("/api/v1/papers/key-findings/stream", json=request)
    assert response.status_code == 200
    assert response.json() == {"analysis": summary}
    assert [json.loads(line.removeprefix("data: ")) for line in streamed.text.splitlines() if line] == [
        {"type": "progress", "phase": "write_key_findings"},
        {"type": "progress", "phase": "check_key_findings_citations"},
        {"type": "result", "data": response.json()},
    ]


def test_benchmark_mode_drops_scores_without_a_matching_quote(monkeypatch):
    async def invoke(messages):
        assert "relevant evaluation conditions" in messages[0].content
        assert "Do not guess a value from ambiguous benchmark table formatting." in messages[0].content
        text = ("- Cityscapes test mIoU was 85.14. [E2]" if len(messages) == 3
                else "- Test mIoU was 83.58. [E1]\n- Test mIoU was -85.14. [E2]")
        return SimpleNamespace(text=text,
                               response_metadata={})

    monkeypatch.setattr(key_findings, "create_chat_model", lambda **_: SimpleNamespace(ainvoke=invoke))
    request = key_findings.KeyFindingsRequest(benchmarkEvidence=True, sources=[
        {"label": "E1", "title": "A", "scope": "FULL_TEXT", "field": "main_findings",
         "value": "", "quote": "Test mIoU was 83.58."},
        {"label": "E2", "title": "B", "scope": "FULL_TEXT", "field": "methodology",
         "value": "-85.14", "quote": "Cityscapes test mIoU was 85.14."},
    ])
    assert asyncio.run(key_findings.write_key_findings(request)).analysis == (
        "- Test mIoU was 83.58. [E1]\n\n- Cityscapes test mIoU was 85.14. [E2]")


@pytest.mark.parametrize("outcome", ["completed", "timeout", "already covered"])
def test_summary_reenters_writer_with_feedback_without_resending_accepted_draft(monkeypatch, outcome):
    first = "The abstract reports that the intervention was acceptable. [E1]"
    result = "The second study reports higher retention after a week. [E2]"
    # A partial comparison must not replace the saved one after a failed repair.
    initial = f"{first}\n\n{result}" if outcome == "already covered" else first
    calls = []
    models = []
    prefix = []

    async def invoke(messages):
        labels = [source["label"] for source in json.loads(messages[1].content)["sources"]]
        calls.append(labels)
        if len(calls) == 1:
            prefix.extend((message.type, message.content) for message in messages)
            return SimpleNamespace(text=initial, response_metadata={})
        assert [(message.type, message.content) for message in messages[:2]] == prefix
        assert len(messages) == 3
        assert messages[2].type == "human"
        assert "COMPARE_CITATION_REQUIRED" in messages[2].content
        assert "- B: [E2], [E3]" in messages[2].content
        assert "- A: [E1]" not in messages[2].content
        assert "exact numeric tokens" in messages[2].content
        assert "retained by the application but omitted" in messages[2].content
        assert "already covers [E1]" in messages[2].content
        assert initial not in messages[2].content
        if outcome == "timeout":
            raise TimeoutError
        return SimpleNamespace(text=f"{result}\n\nThe first paper found no effect. [E1]", response_metadata={})

    def factory(*, model, **_):
        models.append(model)
        return SimpleNamespace(ainvoke=invoke)

    monkeypatch.setattr(key_findings.settings, "m4_key_findings_llm_model", "first-writer")
    monkeypatch.setattr(key_findings.settings, "m4_key_findings_supplement_llm_model", "legacy-supplement-writer")
    monkeypatch.setattr(key_findings, "create_chat_model", factory)
    request = key_findings.KeyFindingsRequest(sources=[
        key_findings.Source(label="E1", title="A", scope="ABSTRACT", field="main_findings",
                            value="", quote="The study reported that the intervention was acceptable."),
        key_findings.Source(label="E2", title="B", scope="FULL_TEXT", field="main_findings",
                            value="", quote="We observed higher retention after a week."),
        key_findings.Source(label="E3", title="B", scope="FULL_TEXT", field="evaluation_metrics",
                            value="", quote="Retention measured how many details participants remembered."),
    ])
    phases = []
    if outcome == "timeout":
        with pytest.raises(key_findings.MissingComparisonCitation):
            asyncio.run(key_findings.write_key_findings(request, phases.append))
    else:
        assert asyncio.run(key_findings.write_key_findings(request, phases.append)).analysis == f"{first}\n\n{result}"
    assert phases == ["write_key_findings", "check_key_findings_citations"] + (
        [] if outcome == "already covered" else ["repair_key_findings", "check_key_findings_citations"])
    assert calls == [["E1", "E2", "E3"]] * (1 if outcome == "already covered" else 2)
    assert models == ["first-writer"] * (1 if outcome == "already covered" else 2)


def test_citation_coverage_distinguishes_two_papers_with_identical_titles():
    source = dict(title="Repeated title", scope="ABSTRACT", field="methodology", value="", quote="The intervention lasted two weeks.")
    sources = [key_findings.Source(label="E1", paperId="first", **source),
               key_findings.Source(label="E2", paperId="second", **source)]
    assert [s.label for s in key_findings._missing_sources(sources, "The intervention lasted two weeks. [E1]")] == ["E2"]



def test_repair_allows_cross_paper_context_but_drops_unrelated_old_claims_and_unknown_labels():
    quotes = {"E1": "The mean was 70 points.", "E2": "The 90th percentile was 78 points."}
    text = (
        "The mean was 70 points. [E1]\n\n"
        "The 90th percentile was 78 points and 90% achieved it. [E2]\n\n"
        "The 90th percentile was 78 points. [E2]\n\n"
        "The mean and percentile are different statistics. [E1] [E2]\n\n"
        "Invented citation [E2] [E9]."
    )
    assert cited_summary(text, quotes, required_labels={"E2"}) == (
        "The 90th percentile was 78 points. [E2]\n\n"
        "The mean and percentile are different statistics. [E1] [E2]"
    )
