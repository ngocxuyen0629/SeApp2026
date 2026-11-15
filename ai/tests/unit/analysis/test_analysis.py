from app.analysis.schemas import AnalyzeRequest
from app.analysis.service import _clean


def test_clean_drops_unverbatim_quotes_and_blank_fields():
    req = AnalyzeRequest(title="T", abstract_text="We use BERT on  SQuAD.\nResults improve.")
    source = req.title + "\n" + req.abstract_text
    raw = {
        "fields": {
            "methodology": {"value": "BERT", "items": [], "confidence": 2, "evidence": [
                {"text": "we use bert on squad."}, {"text": "invented quote"}]},
            "limitations": {"value": "  ", "items": [], "evidence": [{"text": "Results improve."}]},
        },
        "confidence": 0.5,
    }
    out = _clean(raw, source)
    assert [q.text for q in out.fields["methodology"].evidence] == ["we use bert on squad."]
    assert out.fields["methodology"].confidence == 1.0
    assert out.fields["limitations"].evidence == []
    assert len(out.fields) == 9


def test_request_accepts_camel_case():
    r = AnalyzeRequest.model_validate({"paperId": None, "title": "x", "abstractText": "a", "fullText": None})
    assert r.abstract_text == "a"


import asyncio

import app.analysis.service as an
from app.core.config import settings


def _fake_tool(calls):
    async def fake(system, prompt):
        calls.append(prompt)
        quote = "Sentence about SQuAD."
        f = {k: {"value": None, "items": [], "evidence": [], "confidence": 0.1} for k in an.FIELDS}
        if "part" in prompt.split("\n")[3] or "Candidates" in prompt:
            pass
        f["methodology"] = {"value": "BERT", "items": [], "evidence": [{"text": quote}], "confidence": 0.9}
        return {"fields": f, "confidence": 0.8}
    return fake


def test_split_chunks_respects_limits():
    text = "\n\n".join(f"paragraph {i} " + "x" * 900 for i in range(300))
    chunks = an._split_chunks(text)
    assert 1 < len(chunks) <= settings.max_chunks
    assert all(len(c) <= settings.chunk_chars * 1.5 for c in chunks)
    assert an._split_chunks("short") == ["short"]


def test_fulltext_chunked_flow(monkeypatch):
    calls = []
    monkeypatch.setattr(an, "_call_tool", _fake_tool(calls))

    async def fake_fetch(doi, url):
        return "\n\n".join("Sentence about SQuAD. " + "y" * 900 for _ in range(150))

    monkeypatch.setattr(an, "fetch_full_text", fake_fetch)
    req = AnalyzeRequest(title="T", abstract_text="abs", doi="10.1/x", allow_full_text=True)
    out = asyncio.run(an.analyze_paper(req))
    assert out.scope == "FULL_TEXT"
    assert len(calls) > 2  # several chunk calls plus the merge call
    assert out.fields["methodology"].value == "BERT"
    assert [q.text for q in out.fields["methodology"].evidence] == ["Sentence about SQuAD."]


def test_falls_back_to_abstract_then_metadata(monkeypatch):
    monkeypatch.setattr(an, "_call_tool", _fake_tool([]))

    async def none(doi, url):
        return None

    monkeypatch.setattr(an, "fetch_full_text", none)
    out = asyncio.run(an.analyze_paper(AnalyzeRequest(title="T", abstract_text="Sentence about SQuAD.", allow_full_text=True)))
    assert out.scope == "ABSTRACT"
    out = asyncio.run(an.analyze_paper(AnalyzeRequest(title="T", allow_full_text=True)))
    assert out.scope == "METADATA" and out.confidence == 0


def test_slow_fulltext_fetch_falls_back_to_abstract(monkeypatch):
    monkeypatch.setattr(an, "_call_tool", _fake_tool([]))
    monkeypatch.setattr(settings, "fulltext_fetch_timeout_seconds", 0.05)

    async def slow(doi, url):
        await asyncio.sleep(5)
        return "never"

    monkeypatch.setattr(an, "fetch_full_text", slow)
    out = asyncio.run(an.analyze_paper(AnalyzeRequest(title="T", abstract_text="Sentence about SQuAD.", allow_full_text=True)))
    assert out.scope == "ABSTRACT"


def test_slow_fulltext_analysis_falls_back_to_abstract(monkeypatch):
    monkeypatch.setattr(settings, "fulltext_analysis_timeout_seconds", 0.05)
    calls = []

    async def tool(system, prompt):
        calls.append(prompt)
        if "Full text" in prompt:
            await asyncio.sleep(5)
        return await _fake_tool([])(system, prompt)

    async def fetch(doi, url):
        return "Sentence about SQuAD. " + "y" * 3000

    monkeypatch.setattr(an, "_call_tool", tool)
    monkeypatch.setattr(an, "fetch_full_text", fetch)
    out = asyncio.run(an.analyze_paper(AnalyzeRequest(title="T", abstract_text="Sentence about SQuAD.", allow_full_text=True)))
    assert out.scope == "ABSTRACT"
    assert out.fields["methodology"].value == "BERT"
    assert "Abstract:" in calls[-1]


def test_fulltext_failure_without_abstract_is_reported(monkeypatch):
    async def failing(system, prompt):
        raise an.HTTPException(502, "LLM gateway error")

    async def fetch(doi, url):
        return "Sentence about SQuAD. " + "y" * 3000

    monkeypatch.setattr(an, "_call_tool", failing)
    monkeypatch.setattr(an, "fetch_full_text", fetch)
    try:
        asyncio.run(an.analyze_paper(AnalyzeRequest(title="T", allow_full_text=True)))
        raise AssertionError("expected HTTPException")
    except an.HTTPException as e:
        assert e.status_code == 502
