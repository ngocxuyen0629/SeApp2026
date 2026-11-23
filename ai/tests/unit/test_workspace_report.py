import asyncio
import json
from unittest.mock import AsyncMock, Mock

import pytest
from langchain_core.messages import AIMessage
from app.core.errors import ApiProblem
from app.workspace_report import ReportRequest, write_report


def request():
    return ReportRequest(question='/compare tập trung vào phương pháp', section='matrix',
                         snapshot='| Paper | Method |\n|---|---|\n| A | Not reported |', execution_note='Completed')


def test_report_receives_the_request_and_exact_snapshot_without_tools():
    analysis = "### Phương pháp\n\n- **Chưa có thông tin phương pháp.**"
    model = Mock(ainvoke=AsyncMock(return_value=AIMessage(content=json.dumps({"analysis": analysis}))))
    response = asyncio.run(write_report(request(), model))
    assert response.analysis == analysis
    system, user = model.ainvoke.call_args.args[0]
    assert "tiêu đề nhỏ" in system.content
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
