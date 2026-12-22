import asyncio
import json
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from langchain_core.messages import AIMessage
from pydantic import SecretStr

from app.analysis import extraction
from app.core.config import settings
from app.core.llm.factory import create_chat_model
from app.core.llm.usage import UsageLogger, token_usage
from app.gaps import nodes
from app.gaps.schemas import BriefAnnotationsOutput
from app.gaps.workflow import _normalize_links, run_gap_workflow
from evals import m5_evidence_link_repair


def test_responses_stream_preserves_tool_arguments_and_final_usage(monkeypatch, caplog):
    def respond(request):
        payload = json.loads(request.content)
        assert request.url.path == "/v1/responses"
        assert payload["stream"] is True and payload["store"] is False
        assert "prompt_cache_options" not in payload and "prompt_cache_breakpoint" not in request.content.decode()
        assert payload["tool_choice"]["name"] == "record_analysis"
        item = dict(type="function_call", id="fc_a", call_id="call_a", name="record_analysis", arguments="")
        usage = dict(input_tokens=1800, output_tokens=20, total_tokens=1820,
                     input_tokens_details=dict(cached_tokens=1024, cache_write_tokens=128),
                     output_tokens_details=dict(reasoning_tokens=0))
        result = dict(id="resp_a", model="gpt-6.2-sol", created_at=1, object="response",
                      status="completed", usage=usage, output=[dict(item, arguments='{"fields":{}}')])
        events = [
            dict(type="response.output_item.added", output_index=0, item=item),
            dict(type="response.function_call_arguments.delta", output_index=0, item_id="fc_a", delta='{"fields":'),
            dict(type="response.function_call_arguments.delta", output_index=0, item_id="fc_a", delta='{}}'),
            dict(type="response.completed", response=result),
        ]
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                              text="".join(f"data: {json.dumps(e)}\n\n" for e in events))

    monkeypatch.setattr(settings, "llm_base_url", "https://gateway.example/v1")
    monkeypatch.setattr(settings, "llm_api_key", SecretStr("fixture"))
    monkeypatch.setattr(settings, "m4_llm_model", "cx/gpt-6.2-sol")
    monkeypatch.setattr(settings, "llm_responses_streaming", True)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await extraction._call_tool("shared", "paper", http_client=client)

    assert asyncio.run(run()) == {"fields": {}}
    usage, = [json.loads(r.message) for r in caplog.records if r.name == "app.core.llm.usage"]
    assert usage["input_tokens"] == 1800 and usage["output_tokens"] == 20
    assert usage["cache_read_input_tokens"] == 1024 and usage["cache_creation_input_tokens"] == 128


def test_usage_supports_provider_and_langchain_counters():
    raw = {"prompt_tokens": 1500, "completion_tokens": 17,
           "prompt_tokens_details": {"cached_tokens": 1000, "cache_write_tokens": 200}}
    message = AIMessage(content="", response_metadata={"token_usage": raw})
    expected = {"input_tokens": 1500, "output_tokens": 17,
                "cache_read_input_tokens": 1000, "cache_creation_input_tokens": 200}
    assert token_usage(message) == expected
    assert token_usage(SimpleNamespace(usage=SimpleNamespace(**expected))) == expected
    assert token_usage(None, {"input_tokens": 1500, "output_tokens": 17,
                              "input_tokens_details": raw["prompt_tokens_details"]}) == expected
    message.usage_metadata = {"input_tokens": 1500, "output_tokens": 17, "total_tokens": 1517,
                              "input_token_details": {"cache_read": 0}}
    assert token_usage(message) == {**expected, "cache_read_input_tokens": 0}
    assert set(token_usage(None).values()) == {None}


def test_usage_does_not_log_content_or_mix_concurrent_calls(caplog):
    observer = UsageLogger("test")
    first, second = uuid4(), uuid4()
    observer.on_chat_model_start({}, [["private"]], run_id=first, metadata={"langgraph_node": "classify"})
    observer.on_chat_model_start({}, [["private"]], run_id=second,
                                 invocation_params={"tool_choice": {"function": {"name": "record_analysis"}}})
    observer.on_llm_error(ValueError("private"), run_id=second)
    observer.on_llm_end(SimpleNamespace(generations=[], llm_output={"token_usage": {"prompt_tokens": 8}}),
                        run_id=first)
    assert not observer.pending and "private" not in caplog.text
    failed, ok = [json.loads(r.message) for r in caplog.records if r.name.endswith("llm.usage")]
    assert failed["node"] == "record_analysis" and failed["status"] == "FAILED"
    assert ok["node"] == "classify" and ok["input_tokens"] == 8
    assert ok["cache_read_input_tokens"] is None


@pytest.mark.parametrize("reject", [False, True])
def test_m4_cache_boundary_excludes_paper_and_supports_legacy_gateways(monkeypatch, reject):
    sent = []

    def respond(request):
        sent.append(json.loads(request.content))
        if reject and len(sent) == 1:
            return httpx.Response(400, json={"error": {"message": "unknown prompt_cache_options"}})
        return httpx.Response(200, json={
            "id": "chatcmpl-a", "model": "gpt-6.2-sol", "created": 1, "object": "chat.completion",
            "choices": [{"index": 0, "finish_reason": "tool_calls", "message": {
                "role": "assistant", "content": "", "tool_calls": [{"id": "a", "type": "function",
                    "function": {"name": "record_analysis", "arguments": '{"fields":{}}'}}]}}],
            "usage": {"prompt_tokens": 1600, "completion_tokens": 12, "total_tokens": 1612},
        })

    monkeypatch.setattr(settings, "llm_base_url", "https://gateway.example/v1")
    monkeypatch.setattr(settings, "llm_api_key", SecretStr("fixture"))
    monkeypatch.setattr(settings, "m4_llm_model", "cx/gpt-6.2-sol")
    monkeypatch.setattr(settings, "m4_prompt_cache_breakpoint", True)
    monkeypatch.setattr(settings, "llm_responses_streaming", False)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            for paper in ("first", "second"):
                await extraction._call_tool("shared", paper, http_client=client)

    asyncio.run(run())
    assert len(sent) == 2 + int(reject)
    assert sent[0]["prompt_cache_options"] == {"mode": "explicit"}
    assert sent[0]["messages"][0]["content"][0]["prompt_cache_breakpoint"] == {"mode": "explicit"}
    assert sent[0]["messages"][0] == sent[-1]["messages"][0]
    assert sent[0]["tools"] == sent[-1]["tools"]
    assert sent[0]["messages"][1]["content"] == "first"
    assert sent[-1]["messages"][1]["content"] == "second"
    if reject:
        assert "prompt_cache_options" not in sent[1]
        assert sent[1]["messages"][0]["content"] == "shared"


def test_stream_usage_is_logged_once_with_cache_counters(caplog):
    def respond(request):
        assert json.loads(request.content)["stream_options"]["include_usage"]
        chunk = {"id": "chatcmpl-a", "model": "test", "created": 1, "object": "chat.completion.chunk"}
        parts = [
            {**chunk, "choices": [{"index": 0, "delta": {"role": "assistant", "content": "answer"}}]},
            {**chunk, "choices": [], "usage": {"prompt_tokens": 1500, "completion_tokens": 5,
             "total_tokens": 1505, "prompt_tokens_details": {"cached_tokens": 1100, "cache_write_tokens": 0}}},
        ]
        body = "".join(f"data: {json.dumps(p)}\n\n" for p in parts) + "data: [DONE]\n\n"
        return httpx.Response(200, text=body, headers={"content-type": "text/event-stream"})

    async def stream():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            model = create_chat_model(base_url="https://gateway.example/v1", api_key="fixture",
                                      model="test", http_async_client=client)
            return [chunk async for chunk in model.astream("private input")]

    assert asyncio.run(stream())
    events = [json.loads(r.message) for r in caplog.records if r.name.endswith("llm.usage")]
    assert len(events) == 1
    assert events[0]["input_tokens"] == 1500 and events[0]["output_tokens"] == 5
    assert events[0]["cache_read_input_tokens"] == 1100 and events[0]["cache_creation_input_tokens"] == 0


def test_extended_prefix_survives_repair_and_keeps_gap_contract(monkeypatch):
    req, outputs = m5_evidence_link_repair.fixture(link_error="missing")
    calls = []

    async def provider(runtime, deadline, node, kwargs):
        calls.append(kwargs)
        result = outputs.get(node, outputs["build_verification_brief"])
        if node == "repair_output":
            result = json.loads(json.dumps(result))
            result["gaps"][0]["evidenceLinks"].append({
                "evidenceId": m5_evidence_link_repair.CONTEXT, "relation": "CONTEXTUAL",
                "explanation": "Study participants."})
        return AIMessage(content="", tool_calls=[{"name": kwargs["tool_choice"], "args": result, "id": node}])

    monkeypatch.setattr(nodes, "_get_client", lambda: object())
    monkeypatch.setattr(nodes, "provider_call", provider)
    monkeypatch.setattr(settings, "m5_extended_prompt_prefix", False)
    monkeypatch.setattr(settings, "m5_constrain_evidence_links", False)
    ref = asyncio.run(run_gap_workflow(req))
    assert "papers" not in json.loads(calls[2]["messages"][-1]["content"])["snapshot"]
    calls.clear()
    monkeypatch.setattr(settings, "m5_extended_prompt_prefix", True)
    res = asyncio.run(run_gap_workflow(req))
    assert res.gaps and res.gaps == ref.gaps and len(calls) == 4
    for left, right in zip(calls, calls[1:]):
        assert left["tools"] == right["tools"]
        assert left["messages"] == right["messages"][:-1]
    assert "validationErrors" in json.loads(calls[-1]["messages"][-1]["content"])


@pytest.mark.parametrize("variant,error,expected", [
    ("A", "unexpected", "TTTT"), ("B", "unexpected", "SSSS"),
    ("C", "unexpected", "TTST"), ("D", "unexpected", "TTT"),
    ("D", "both", "TTTS"), ("D", "missing", "TTTS"),
])
def test_extended_node_routing_and_safe_normalization(monkeypatch, variant, error, expected):
    fixture = m5_evidence_link_repair
    request, outputs = fixture.fixture(link_error=error)
    monkeypatch.setattr(settings, "m5_extended_prompt_prefix", True)
    monkeypatch.setattr(settings, "m5_llm_model", "S" if variant == "B" else "T")
    monkeypatch.setattr(settings, "m5_constrain_evidence_links", False)
    monkeypatch.setattr(settings, "m5_brief_llm_model", "S" if variant == "C" else "")
    monkeypatch.setattr(settings, "m5_repair_llm_model", "S" if variant == "D" else "")
    monkeypatch.setattr(settings, "m5_normalize_evidence_links", variant == "D")
    monkeypatch.setattr(nodes, "_get_client", lambda model=None: model or settings.m5_llm_model)
    calls = []

    async def invoke(runtime, deadline, node, kwargs):
        assert runtime["client"] == runtime["activeModel"]
        calls.append(runtime["client"])
        if node == "repair_output":
            if variant == "D":
                errors = json.loads(kwargs["messages"][-1]["content"])["validationErrors"]
                assert errors[0]["missingEvidenceIds"] and not errors[0]["unexpectedEvidenceIds"]
            args = fixture.fixture(link_error="unexpected")[1]["build_verification_brief"]
            args["gaps"][0]["evidenceLinks"].pop(1)
        else:
            args = outputs[node]
        return AIMessage(content="", tool_calls=[{"name": kwargs["tool_choice"], "args": args, "id": node}])

    monkeypatch.setattr(nodes, "provider_call", invoke)
    result = asyncio.run(run_gap_workflow(request))
    assert "".join(calls) == expected
    assert {str(l.evidence_id): l.relation for l in result.gaps[0].evidence_links} == fixture.EXPECTED_LINKS


@pytest.mark.parametrize("protected", ["citation", "direction", "counterevidence"])
def test_normalization_keeps_cited_and_opposing_links(protected):
    fixture = m5_evidence_link_repair
    raw = fixture.fixture(link_error="unexpected")[1]["build_verification_brief"]
    gap = raw["gaps"][0]
    if protected == "counterevidence":
        gap["evidenceLinks"][1]["relation"] = "CONTRADICTING"
    else:
        gap["potentialDirections"] = [{"title": "Follow-up study", "rationale": "Cited"}]
        target = gap if protected == "citation" else gap["potentialDirections"][0]
        target["citationAnchors"] = [{"text": "Cited", "evidenceIds": [fixture.UNRELATED]}]
    annotations = BriefAnnotationsOutput.model_validate(raw)
    errors = [{"code": "EVIDENCE_LINK_PREMISE_COVERAGE_MISMATCH", "candidateId": gap["candidateId"],
               "unexpectedEvidenceIds": [fixture.UNRELATED]}]
    assert _normalize_links(annotations, errors) == 0
    assert len(annotations.gaps[0].evidence_links) == 3
