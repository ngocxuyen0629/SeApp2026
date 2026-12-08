import asyncio
import json
from types import SimpleNamespace

import pytest

from app.analysis import key_findings
from app.analysis.key_findings import NO_FINDINGS, cited_summary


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


def test_summary_accepts_long_form_from_model(monkeypatch):
    insight = "- Both methods build a multiscale representation and use the same dataset; "
    context = "the first uses a hierarchical transformer and the second uses convolutional attention "
    summary = "## Methods\n\n" + "\n".join(insight + context * 2 + "[E1]" for _ in range(5))
    assert len(summary) > 900

    async def invoke(messages):
        return SimpleNamespace(text=json.dumps({"analysis": summary}), response_metadata={})

    def factory(*, model, **_):
        assert model == "summary-model"
        return SimpleNamespace(ainvoke=invoke)

    monkeypatch.setattr(key_findings.settings, "m4_key_findings_llm_model", "summary-model")
    monkeypatch.setattr(key_findings, "create_chat_model", factory)
    request = key_findings.KeyFindingsRequest(sources=[
        {"label": "E1", "title": "A", "scope": "FULL_TEXT", "field": "methodology", "value": "", "quote": context},
    ])
    assert asyncio.run(key_findings.write_key_findings(request)).analysis == summary


def test_benchmark_mode_drops_scores_without_a_matching_quote(monkeypatch):
    async def invoke(messages):
        assert "relevant evaluation conditions" in messages[0].content
        return SimpleNamespace(text='{"analysis":"- Test mIoU was 83.58. [E1]\\n- Test mIoU was -85.14. [E2]"}',
                               response_metadata={})

    monkeypatch.setattr(key_findings, "create_chat_model", lambda **_: SimpleNamespace(ainvoke=invoke))
    request = key_findings.KeyFindingsRequest(benchmarkEvidence=True, sources=[
        {"label": "E1", "title": "A", "scope": "FULL_TEXT", "field": "main_findings",
         "value": "", "quote": "Test mIoU was 83.58."},
        {"label": "E2", "title": "B", "scope": "FULL_TEXT", "field": "methodology",
         "value": "-85.14", "quote": "Cityscapes test mIoU was 85.14."},
    ])
    assert asyncio.run(key_findings.write_key_findings(request)).analysis == "- Test mIoU was 83.58. [E1]"
