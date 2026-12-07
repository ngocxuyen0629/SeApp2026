import asyncio
from types import SimpleNamespace

from app.analysis import key_findings
from app.analysis.key_findings import NO_FINDINGS, valid_key_findings


def test_key_findings_require_known_citations_on_every_bullet():
    labels = {"E1", "E2"}
    assert valid_key_findings("- Both studies used the dataset [E1] [E2].", labels)
    assert valid_key_findings(NO_FINDINGS, labels)
    assert not valid_key_findings("- The papers disagree [E3].", labels)
    assert not valid_key_findings("- Both studied the same dataset [E1].\n- One was better.", labels)
    assert not valid_key_findings("- A link [here](https://example.org) [E1].", labels)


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
