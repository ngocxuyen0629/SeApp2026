import asyncio
import base64
from unittest.mock import Mock

import httpx
import pymupdf
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage
from openai import APIConnectionError, APITimeoutError, APIStatusError

from app.analysis import extraction, workflow
from app.analysis.schemas import AnalyzeRequest
from app.analysis.source_spans import attach_source_quotes, make_blocks
from app.api.analysis import router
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
            "research_objective": {"value": "Predict outcomes", "evidence": [{"text": "invented quote"}]},
        },
        "confidence": 0.5,
    }
    out = extraction.validate_evidence(raw, source)
    assert [q.text for q in out.fields["methodology"].evidence] == ["we use bert on squad."]
    assert out.fields["methodology"].confidence == 1.0
    assert out.fields["limitations"].evidence == []
    assert out.fields["research_objective"].value is None
    assert len(out.fields) == 9


def test_request_accepts_camel_case():
    r = AnalyzeRequest.model_validate({"paperId": None, "title": "x", "abstractText": "a", "fullText": None})
    assert r.abstract_text == "a"


def test_analysis_reads_uploaded_pdf(monkeypatch):
    calls = []
    monkeypatch.setattr(extraction, "_call_tool", _fake_tool(calls, block_id="B0002"))
    with pymupdf.open() as document:
        document.new_page().insert_text((72, 72), "First page without the quoted result.")
        document.new_page().insert_text((72, 72), "Sentence about SQuAD.")
        pdf = base64.b64encode(document.tobytes()).decode("ascii")
    request = AnalyzeRequest.model_validate({"title": "Uploaded study", "pdfBase64": pdf})
    result = asyncio.run(workflow.analyze_paper(request))
    assert result.scope == "FULL_TEXT"
    assert result.fields["methodology"].evidence[0].text == "Sentence about SQuAD."
    assert result.fields["methodology"].evidence[0].location == "PDF p. 2"


def _fake_tool(calls, *, block_id="B0001"):
    async def fake(system, prompt, *, http_client=None):
        calls.append(prompt)
        return {"fields": {"methodology": {
            "value": "BERT", "confidence": 0.9,
            "evidence_spans": [{"start_block": block_id, "end_block": None, "text": "Sentence about SQuAD."}],
        }}, "confidence": 0.8}
    return fake


@pytest.mark.parametrize(("override", "expected"), [
    (None, "cx/gpt-6.2-sol"),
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


@pytest.mark.parametrize("fields", ['{"methodology": {"value": "Survey"}}', ["invalid"]])
def test_m4_handles_non_object_fields_from_model(monkeypatch, fields):
    async def invoke(*args, **kwargs):
        return AIMessage(content="", tool_calls=[{
            "name": "record_analysis", "args": {"fields": fields}, "id": "m4-tool",
        }])

    monkeypatch.setattr(extraction, "invoke_with_nvidia_fallback", invoke)
    monkeypatch.setattr(extraction, "create_chat_model", Mock())
    if isinstance(fields, str):
        assert asyncio.run(extraction._call_tool("system", "prompt"))["fields"]["methodology"]["value"] == "Survey"
    else:
        with pytest.raises(HTTPException) as error:
            asyncio.run(extraction._call_tool("system", "prompt"))
        assert error.value.status_code == 502


@pytest.mark.parametrize("enabled", [True, False])
def test_m4_analyze_routes_share_the_gateway_client_for_the_app_lifetime(monkeypatch, enabled):
    from app import main

    async def no_preload(path):
        return None

    class Model:
        def bind_tools(self, *args, **kwargs):
            return self

        async def ainvoke(self, messages):
            return AIMessage(content="", tool_calls=[{"name": "record_analysis", "args": {"fields": {}}, "id": "m4"}])

    seen = []

    def make_model(*, http_async_client, **kwargs):
        seen.append(http_async_client)
        return Model()

    monkeypatch.setattr(main, "preload_docling", no_preload)
    monkeypatch.setattr(settings, "m4_llm_http2", enabled)
    monkeypatch.setattr(extraction, "create_chat_model", make_model)
    with TestClient(main.app) as client:
        gateway = main.app.state.paper_analysis_http_client
        body = {"title": "Evaluation paper", "abstractText": "A study measured student outcomes."}
        assert client.post("/api/v1/papers/analyze", json=body).status_code == 200
        stream = client.post("/api/v1/papers/analyze/stream", json=body)
        assert stream.status_code == 200
        assert '"type": "result"' in stream.text
        assert seen == [gateway, gateway]
        if enabled:
            assert isinstance(gateway, httpx.AsyncClient) and not gateway.is_closed
        else:
            assert gateway is None
    if enabled:
        assert gateway.is_closed


@pytest.mark.parametrize(("error", "attempts"), [
    (APIConnectionError, 2),
    (APITimeoutError, 1),
    (503, 2),
    (400, 1),
    (RuntimeError, 1),
])
def test_gateway_retry_is_bounded_and_only_handles_transient_errors(monkeypatch, error, attempts):
    calls = []

    class Model:
        def bind_tools(self, *args, **kwargs):
            return self

        async def ainvoke(self, messages):
            calls.append(messages)
            if isinstance(error, int):
                request = httpx.Request("POST", "https://gateway.example")
                raise APIStatusError("gateway error", response=httpx.Response(error, request=request), body=None)
            if issubclass(error, APIConnectionError):
                raise error(request=httpx.Request("POST", "https://gateway.example"))
            raise error("unexpected model error")

    monkeypatch.setattr(extraction, "create_chat_model", lambda **kwargs: Model())

    with pytest.raises(HTTPException) as exc:
        asyncio.run(extraction._call_tool("system", "prompt"))

    assert exc.value.status_code == 502
    assert isinstance(exc.value.__cause__, APIStatusError if isinstance(error, int) else error)
    assert len(calls) == attempts


def test_gateway_503_retry_can_succeed(monkeypatch):
    calls = []

    class Model:
        def bind_tools(self, *args, **kwargs):
            return self

        async def ainvoke(self, messages):
            calls.append(messages)
            if len(calls) == 1:
                request = httpx.Request("POST", "https://gateway.example")
                raise APIStatusError("unavailable", response=httpx.Response(503, request=request), body=None)
            return AIMessage(content="", tool_calls=[{"name": "record_analysis", "args": {"fields": {}}, "id": "m4"}])

    monkeypatch.setattr(extraction, "create_chat_model", lambda **kwargs: Model())
    assert asyncio.run(extraction._call_tool("system", "prompt")) == {"fields": {}}
    assert len(calls) == 2


def test_fulltext_at_token_limit_is_extracted_once_without_truncation(monkeypatch):
    calls = []
    async def valid_tool(system, prompt, *, http_client=None):
        calls.append(prompt)
        return {"fields": {"methodology": {"value": "a", "evidence_spans": [
            {"start_block": "B0001", "end_block": None, "text": "a"}]}}, "confidence": 0.8}

    monkeypatch.setattr(extraction, "_call_tool", valid_tool)
    text = "a" + " a" * 63_999
    req = AnalyzeRequest(title="T", full_text=text)
    out = asyncio.run(workflow.analyze_paper(req))
    assert out.scope == "FULL_TEXT"
    assert len(calls) == 1
    numbered = calls[0].split("Full text:\n", 1)[1]
    assert " ".join(block.split("] ", 1)[1] for block in numbered.split("\n\n")) == text


def test_spans_restore_original_text_and_reject_wrong_locations_or_partial_scores():
    text = "Table 1. Test accuracy\n\nAtlas: 83.58\n\nDescription continues."
    spans = [
        {"start_block": "B0001", "end_block": "B0002", "text": "Test accuracy atlas: 83.58"},
        {"start_block": "B0001", "end_block": None, "text": "83.58"},
        {"start_block": "B0002", "end_block": None, "text": "83.5"},
        {"start_block": "B0002", "end_block": None, "text": "58"},
        {"start_block": "B0001", "end_block": "B0003", "text": "Table 1."},
        {"start_block": "B0003", "end_block": "B0002", "text": "Atlas: 83.58"},
        {"start_block": "B0002", "end_block": None, "text": "83.58"},
    ]
    result = attach_source_quotes({"fields": {"main_findings": {"evidence_spans": spans}}}, text, make_blocks(text))
    assert result["fields"]["main_findings"]["evidence"] == [
        {"text": "Test accuracy\n\nAtlas: 83.58"}, {"text": "83.58"},
    ]


@pytest.mark.parametrize("source", ["fullText", "pdfBase64", "abstractText"])
def test_oversized_analysis_returns_413_without_model_call(monkeypatch, source):
    text = "a" + " a" * 64_000
    calls = []
    monkeypatch.setattr(extraction, "_call_tool", _fake_tool(calls))

    async def read_uploaded(*args, **kwargs):
        return workflow.PdfText(text, [text])

    monkeypatch.setattr(workflow, "read_pdf", read_uploaded)
    body = {"title": "T", "abstractText": "A short abstract.",
            source: "cGRm" if source == "pdfBase64" else text}
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        response = client.post("/api/v1/papers/analyze", json=body)

    assert response.status_code == 413
    assert "too large" in response.json()["detail"]
    assert not calls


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

    async def tool(system, prompt, *, http_client=None):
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
    async def failing(system, prompt, *, http_client=None):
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
            async for _, update in workflow._analysis_graph.compile().astream(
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


def test_graph_returns_504_on_full_text_timeout_without_abstract(monkeypatch):
    monkeypatch.setattr(settings, "fulltext_analysis_timeout_seconds", 0.05)

    async def slow_tool(system, prompt, *, http_client=None):
        await asyncio.sleep(5)

    monkeypatch.setattr(extraction, "_call_tool", slow_tool)
    with pytest.raises(workflow.HTTPException) as failure:
        asyncio.run(workflow.analyze_paper(AnalyzeRequest(title="T", full_text="Short full text.")))

    assert failure.value.status_code == 504


@pytest.mark.parametrize("repair_result", ["valid", "invalid", "malformed", "error", "timeout"])
def test_fulltext_graph_reuses_extract_once_with_feedback(monkeypatch, repair_result):
    calls = []
    phases = []
    if repair_result == "timeout":
        monkeypatch.setattr(settings, "fulltext_analysis_timeout_seconds", 0.5)

    async def tool(system, prompt, *, http_client=None):
        calls.append((system, prompt))
        if len(calls) == 1:
            return {"fields": {
                "methodology": {"value": "BERT", "evidence_spans": [
                    {"start_block": "B0001", "end_block": None, "text": "Sentence about SQuAD."}]},
                "dataset_or_sample": {"value": "SQuAD", "evidence_spans": [
                    {"start_block": "B9999", "end_block": None, "text": "Sentence about SQuAD."}]},
                "main_findings": {"value": "unsupported", "evidence_spans": [
                    {"start_block": "B0001", "end_block": None, "text": "invented quote"}]},
            }, "confidence": 0.8}
        assert len(calls) == 2
        assert system == calls[0][0]
        assert prompt.startswith(calls[0][1])
        assert 'Unknown or invalid block ID' in prompt
        assert 'not a contiguous verbatim excerpt' in prompt
        if repair_result == "error":
            raise HTTPException(502, "provider error")
        if repair_result == "timeout":
            await asyncio.sleep(2)
        if repair_result == "malformed":
            return {"fields": {"dataset_or_sample": {"value": ["invalid type"]}}, "confidence": 0.3}
        return {"fields": {
            "methodology": {"value": "changed", "evidence_spans": [
                {"start_block": "B0001", "end_block": None, "text": "Sentence about SQuAD."}]},
            "dataset_or_sample": {"value": "SQuAD", "evidence_spans": [
                {"start_block": "B0001" if repair_result == "valid" else "B9999",
                 "end_block": None, "text": "Sentence about SQuAD."}]},
        }, "confidence": 0.3}

    monkeypatch.setattr(extraction, "_call_tool", tool)
    result = asyncio.run(workflow.analyze_paper(
        AnalyzeRequest(title="T", full_text="Sentence about SQuAD.", abstract_text="Fallback abstract."),
        phases.append,
    ))
    assert phases == ["resolve_source", "extract_full_text", "validate_evidence", "extract_full_text", "validate_evidence"]
    assert len(calls) == 2
    assert result.scope == "FULL_TEXT"
    assert result.confidence == 0.8
    assert result.fields["methodology"].value == "BERT"
    assert result.fields["main_findings"].value is None
    assert bool(result.fields["dataset_or_sample"].evidence) == (repair_result == "valid")
