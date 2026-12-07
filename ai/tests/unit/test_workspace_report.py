import asyncio
import json
from unittest.mock import AsyncMock, Mock

import pytest
from langchain_core.messages import AIMessage
from app.core.errors import ApiProblem
from app.workspace_report import NO_KEY_FINDINGS, ReportRequest, stream_research_report, write_report


def request():
    return ReportRequest(question='/compare tập trung vào phương pháp', section='matrix',
                         snapshot='| Paper | Method |\n|---|---|\n| A | Not reported |', execution_note='Completed')


def test_report_receives_the_request_and_exact_snapshot_without_tools():
    analysis = "### Phương pháp\n\n- **Chưa có thông tin phương pháp.**"
    model = Mock(ainvoke=AsyncMock(return_value=AIMessage(content=json.dumps({"analysis": analysis}))))
    response = asyncio.run(write_report(request(), model))
    assert response.analysis == analysis
    system, user = model.ainvoke.call_args.args[0]
    assert "small headings" in system.content
    payload = user.content
    assert '/compare' in payload and 'Not reported' in payload
    model.bind_tools.assert_not_called()


@pytest.mark.parametrize('content', ['{"analysis":"[Bịa nguồn](https://invented.test)"}', '{"analysis":"Theo [E999]."}', '{}', 'not JSON'])
def test_invalid_or_invented_source_output_fails_closed(content):
    model = Mock(ainvoke=AsyncMock(return_value=AIMessage(content=content)))
    with pytest.raises(ApiProblem) as error:
        asyncio.run(write_report(request(), model))
    assert error.value.code == 'CHAT_REPORT_FAILED'


def test_provider_error_does_not_expose_private_response():
    model = Mock(ainvoke=AsyncMock(side_effect=RuntimeError('private token')))
    with pytest.raises(ApiProblem) as error:
        asyncio.run(write_report(request(), model))
    assert 'private' not in error.value.message


def test_only_defined_evidence_aliases_can_be_cited():
    req = request().model_copy(update={"snapshot": "| A | [E999] |\n\n- **E1** (`id`) — Stored quote"})
    model = Mock(ainvoke=AsyncMock(return_value=AIMessage(content='{"analysis":"Theo [E1], dữ liệu còn hạn chế."}')))
    assert '[E1]' in asyncio.run(write_report(req, model)).analysis
    model.ainvoke.return_value = AIMessage(content='{"analysis":"Theo [E999]."}')
    with pytest.raises(ApiProblem):
        asyncio.run(write_report(req, model))


@pytest.mark.parametrize("section", ["matrix", "gaps"])
def test_reports_accept_only_aliases_from_the_stored_evidence_context(section):
    req = request().model_copy(update={
        "section": section,
        "snapshot": "| A | Reported [E1] |",
        "context": json.dumps({"rows": [{"paper": "A [E999]"}],
                               "evidence": {"E1": {"quote": "Stored quote [E998]"}}}),
    })
    model = Mock(ainvoke=AsyncMock(return_value=AIMessage(content='{"analysis":"Theo [E1], kết quả còn hạn chế."}')))
    assert '[E1]' in asyncio.run(write_report(req, model)).analysis
    model.ainvoke.return_value = AIMessage(content='{"analysis":"Theo [E998] và [E999]."}')
    with pytest.raises(ApiProblem):
        asyncio.run(write_report(req, model))


@pytest.mark.parametrize("analysis, valid", [
    ("- The study used two cohorts [E1].", True),
    ("- The study used two cohorts [E2].", False),
    ("- The study used two cohorts.", False),
    ("## Summary\n- The study used two cohorts [E1].", False),
])
def test_comparison_only_emits_short_findings_with_usable_citations(analysis, valid):
    req = request().model_copy(update={
        "key_findings": True,
        "context": json.dumps({"evidence": {
            "E1": {"quote": "We evaluated two cohorts.", "status": "UNVERIFIED"},
            "E2": {"quote": "Unrelated", "status": "REJECTED"},
        }}),
    })
    model = Mock(ainvoke=AsyncMock(return_value=AIMessage(content=json.dumps({"analysis": analysis}))))

    async def collect():
        return [json.loads(event) async for event in stream_research_report(req, model)]

    events = asyncio.run(collect())
    assert events == ([{"type": "text", "delta": analysis}, {"type": "done"}] if valid else [])


def test_comparison_without_citable_evidence_skips_the_model():
    model = Mock(ainvoke=AsyncMock())
    req = request().model_copy(update={"key_findings": True})
    assert asyncio.run(write_report(req, model)).analysis == NO_KEY_FINDINGS
    model.ainvoke.assert_not_called()
