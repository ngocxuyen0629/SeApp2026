import asyncio
import base64
from collections import Counter

import httpx
import pymupdf
import pytest
from fastapi import HTTPException
from langchain_core.messages import AIMessage
from openai import APIConnectionError, APITimeoutError

from app.analysis import extraction, workflow
from app.analysis.schemas import AnalyzeRequest
from app.core.config import Settings, settings
from app.core.llm.factory import create_chat_model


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
    out = extraction.validate_evidence(raw, source)
    assert [q.text for q in out.fields["methodology"].evidence] == ["we use bert on squad."]
    assert out.fields["methodology"].confidence == 1.0
    assert out.fields["limitations"].evidence == []
    assert len(out.fields) == 9


def test_request_accepts_camel_case():
    r = AnalyzeRequest.model_validate({"paperId": None, "title": "x", "abstractText": "a", "fullText": None})
    assert r.abstract_text == "a"


def test_analysis_reads_uploaded_pdf(monkeypatch):
    calls = []
    monkeypatch.setattr(extraction, "_call_tool", _fake_tool(calls))
    with pymupdf.open() as document:
        document.new_page().insert_text((72, 72), "First page without the quoted result.")
        document.new_page().insert_text((72, 72), "Sentence about SQuAD.")
        pdf = base64.b64encode(document.tobytes()).decode("ascii")
    request = AnalyzeRequest.model_validate({"title": "Uploaded study", "pdfBase64": pdf})
    result = asyncio.run(workflow.analyze_paper(request))
    assert result.scope == "FULL_TEXT"
    assert result.fields["methodology"].evidence[0].text == "Sentence about SQuAD."
    assert result.fields["methodology"].evidence[0].location == "PDF p. 2"


def _fake_tool(calls):
    async def fake(system, prompt):
        calls.append(prompt)
        quote = "Sentence about SQuAD."
        f = {k: {"value": None, "items": [], "evidence": [], "confidence": 0.1} for k in workflow.FIELDS}
        if "part" in prompt.split("\n")[3] or "Candidates" in prompt:
            pass
        f["methodology"] = {"value": "BERT", "items": [], "evidence": [{"text": quote}], "confidence": 0.9}
        return {"fields": f, "confidence": 0.8}
    return fake


def test_split_chunks_respects_limits():
    text = "\n\n".join(f"paragraph {i} " + "x" * 900 for i in range(300))
    chunks = extraction.split_chunks(text)
    assert 1 < len(chunks) <= settings.max_chunks
    assert all(len(c) <= settings.chunk_chars * 1.5 for c in chunks)
    assert extraction.split_chunks("short") == ["short"]


@pytest.mark.parametrize(("override", "expected"), [
    (None, "cx/gpt-6.1-terra"),
    ("m4-alternate", "m4-alternate"),
    ("", "shared-model"),
])
def test_m4_model_setting_is_independent_of_shared_model(monkeypatch, override, expected):
    monkeypatch.delenv("M4_LLM_MODEL", raising=False)
    if override is not None:
        monkeypatch.setenv("M4_LLM_MODEL", override)
    config = Settings(_env_file=None, llm_model="shared-model")
    monkeypatch.setattr(extraction, "settings", config)
    calls = []

    class Model:
        def bind_tools(self, *args, **kwargs):
            return self

        async def ainvoke(self, messages):
            return AIMessage(content="", tool_calls=[{
                "name": "record_analysis", "args": {"fields": {}}, "id": "m4-tool",
            }])

    def create_m4_model(**kwargs):
        calls.append(create_chat_model(config=config, base_url="https://gateway.example",
                                       api_key="fixture-key", **kwargs).model_name)
        return Model()

    monkeypatch.setattr(extraction, "create_chat_model", create_m4_model)
    assert asyncio.run(extraction._call_tool("system", "prompt")) == {"fields": {}}
    assert calls == [expected]
    shared = create_chat_model(config=config, base_url="https://gateway.example", api_key="fixture-key")
    assert shared.model_name == "shared-model"


def test_gateway_connection_retry_only_replays_failed_chunk(monkeypatch):
    calls = Counter()

    class Model:
        def bind_tools(self, *args, **kwargs):
            return self

        async def ainvoke(self, messages):
            chunk = messages[-1].content.rsplit("\n", 1)[-1]
            calls[chunk] += 1
            if chunk == "retry me" and calls[chunk] == 1:
                raise APIConnectionError(request=httpx.Request("POST", "https://gateway.example"))
            return chunk

    monkeypatch.setattr(extraction, "create_chat_model", lambda **kwargs: Model())
    monkeypatch.setattr(extraction, "tool_arguments", lambda message, name: {"chunk": message})

    result = asyncio.run(extraction.extract_chunks("Title", ["success", "retry me"]))

    assert result == [{"chunk": "success"}, {"chunk": "retry me"}]
    assert calls == {"success": 1, "retry me": 2}


@pytest.mark.parametrize(("error", "attempts"), [
    (APIConnectionError, 2),
    (APITimeoutError, 1),
    (RuntimeError, 1),
])
def test_gateway_retry_is_bounded_and_only_handles_connection_errors(monkeypatch, error, attempts):
    calls = []

    class Model:
        def bind_tools(self, *args, **kwargs):
            return self

        async def ainvoke(self, messages):
            calls.append(messages)
            if issubclass(error, APIConnectionError):
                raise error(request=httpx.Request("POST", "https://gateway.example"))
            raise error("unexpected model error")

    monkeypatch.setattr(extraction, "create_chat_model", lambda **kwargs: Model())

    with pytest.raises(HTTPException) as exc:
        asyncio.run(extraction._call_tool("system", "prompt"))

    assert exc.value.status_code == 502
    assert isinstance(exc.value.__cause__, error)
    assert len(calls) == attempts


def test_fulltext_chunked_flow(monkeypatch):
    calls = []
    monkeypatch.setattr(extraction, "_call_tool", _fake_tool(calls))

    async def fake_fetch(doi, url, **kwargs):
        pages = ["Sentence about SQuAD. " + "y" * 900 for _ in range(150)]
        return workflow.PdfText("\n\n".join(pages), pages)

    monkeypatch.setattr(workflow, "fetch_full_text", fake_fetch)
    req = AnalyzeRequest(title="T", abstract_text="abs", doi="10.1/x", allow_full_text=True)
    out = asyncio.run(workflow.analyze_paper(req))
    assert out.scope == "FULL_TEXT"
    assert len(calls) > 2  # several chunk calls plus the merge call
    assert out.fields["methodology"].value == "BERT"
    assert [q.text for q in out.fields["methodology"].evidence] == ["Sentence about SQuAD."]
    assert out.fields["methodology"].evidence[0].location is None


def test_falls_back_to_abstract_then_metadata(monkeypatch):
    monkeypatch.setattr(extraction, "_call_tool", _fake_tool([]))

    async def none(doi, url, **kwargs):
        return None

    monkeypatch.setattr(workflow, "fetch_full_text", none)
    out = asyncio.run(workflow.analyze_paper(AnalyzeRequest(title="T", abstract_text="Sentence about SQuAD.", allow_full_text=True)))
    assert out.scope == "ABSTRACT"
    assert out.fields["methodology"].evidence[0].location == "Abstract"
    out = asyncio.run(workflow.analyze_paper(AnalyzeRequest(title="T", allow_full_text=True)))
    assert out.scope == "METADATA" and out.confidence == 0


def test_slow_fulltext_fetch_falls_back_to_abstract(monkeypatch):
    monkeypatch.setattr(extraction, "_call_tool", _fake_tool([]))
    monkeypatch.setattr(settings, "fulltext_fetch_timeout_seconds", 0.05)

    async def slow(doi, url, **kwargs):
        await asyncio.sleep(5)
        return "never"

    monkeypatch.setattr(workflow, "fetch_full_text", slow)
    out = asyncio.run(workflow.analyze_paper(AnalyzeRequest(title="T", abstract_text="Sentence about SQuAD.", allow_full_text=True)))
    assert out.scope == "ABSTRACT"


def test_slow_fulltext_analysis_falls_back_to_abstract(monkeypatch):
    monkeypatch.setattr(settings, "fulltext_analysis_timeout_seconds", 0.05)
    calls = []

    async def tool(system, prompt):
        calls.append(prompt)
        if "Full text" in prompt:
            await asyncio.sleep(5)
        return await _fake_tool([])(system, prompt)

    async def fetch(doi, url, **kwargs):
        text = "Sentence about SQuAD. " + "y" * 3000
        return workflow.PdfText(text, [text])

    monkeypatch.setattr(extraction, "_call_tool", tool)
    monkeypatch.setattr(workflow, "fetch_full_text", fetch)
    out = asyncio.run(workflow.analyze_paper(AnalyzeRequest(title="T", abstract_text="Sentence about SQuAD.", allow_full_text=True)))
    assert out.scope == "ABSTRACT"
    assert out.fields["methodology"].value == "BERT"
    assert "Abstract:" in calls[-1]


def test_fulltext_failure_without_abstract_is_reported(monkeypatch):
    async def failing(system, prompt):
        raise workflow.HTTPException(502, "LLM gateway error")

    async def fetch(doi, url, **kwargs):
        text = "Sentence about SQuAD. " + "y" * 3000
        return workflow.PdfText(text, [text])

    monkeypatch.setattr(extraction, "_call_tool", failing)
    monkeypatch.setattr(workflow, "fetch_full_text", fetch)
    try:
        asyncio.run(workflow.analyze_paper(AnalyzeRequest(title="T", allow_full_text=True)))
        raise AssertionError("expected HTTPException")
    except workflow.HTTPException as e:
        assert e.status_code == 502


def _graph_nodes(request):
    async def collect():
        return [
            node
            async for _, update in workflow._analysis_graph.astream(
                {"request": request}, stream_mode="updates", subgraphs=True,
            )
            for node in update
        ]

    return asyncio.run(collect())


def test_graph_routes_metadata_without_model_call(monkeypatch):
    async def unexpected(system, prompt):
        raise AssertionError("metadata must skip the LLM")

    monkeypatch.setattr(extraction, "_call_tool", unexpected)
    req = AnalyzeRequest(title="T", scope="FULL_TEXT")
    assert _graph_nodes(req) == ["resolve_source", "metadata"]
    assert asyncio.run(workflow.analyze_paper(req)).scope == "METADATA"


def test_graph_splits_extracts_merges_and_validates_long_full_text(monkeypatch):
    monkeypatch.setattr(settings, "single_pass_chars", 30)
    monkeypatch.setattr(settings, "chunk_chars", 40)
    calls = []
    monkeypatch.setattr(extraction, "_call_tool", _fake_tool(calls))
    req = AnalyzeRequest(title="T", full_text="Sentence about SQuAD.\n\n" + "y" * 35)
    assert _graph_nodes(req) == [
        "resolve_source", "split_chunks", "extract_chunks", "merge_chunks", "extract_full_text", "validate_evidence",
    ]
    assert len(calls) == 3


def test_graph_falls_back_when_the_merge_times_out(monkeypatch):
    monkeypatch.setattr(settings, "single_pass_chars", 30)
    monkeypatch.setattr(settings, "chunk_chars", 40)
    monkeypatch.setattr(settings, "fulltext_analysis_timeout_seconds", 0.2)
    calls = []
    extract = _fake_tool(calls)

    async def tool(system, prompt):
        if system == extraction.MERGE_PROMPT:
            calls.append(prompt)
            await asyncio.sleep(5)
        return await extract(system, prompt)

    monkeypatch.setattr(extraction, "_call_tool", tool)
    req = AnalyzeRequest(title="T", abstract_text="Sentence about SQuAD.",
                         full_text="Sentence about SQuAD.\n\n" + "y" * 35)
    assert _graph_nodes(req) == [
        "resolve_source", "split_chunks", "extract_chunks", "extract_full_text",
        "extract_abstract", "validate_evidence",
    ]
    assert "Candidates per field:" in calls[-2]
    assert "Abstract:" in calls[-1]


def test_graph_returns_504_on_full_text_timeout_without_abstract(monkeypatch):
    monkeypatch.setattr(settings, "fulltext_analysis_timeout_seconds", 0.05)

    async def slow_tool(system, prompt):
        await asyncio.sleep(5)

    monkeypatch.setattr(extraction, "_call_tool", slow_tool)
    with pytest.raises(workflow.HTTPException) as failure:
        asyncio.run(workflow.analyze_paper(AnalyzeRequest(title="T", full_text="Short full text.")))

    assert failure.value.status_code == 504
