import asyncio
import json
from types import SimpleNamespace

import pytest

from app.workspace_report import PaperSummaryRequest, ReportRequest, stream_paper_summary, stream_research_report


@pytest.mark.parametrize("stream, payload", [
    (stream_paper_summary, PaperSummaryRequest(question="/papers", table="Bài mẫu", execution_note="1 bài.")),
    (stream_research_report, ReportRequest(question="/compare", section="matrix", snapshot="Bài mẫu", execution_note="")),
])
def test_report_streams_allow_flexible_markdown_in_the_narrative(stream, payload):
    text = "### Nhận xét\n\n- **Dữ liệu hiện có còn hạn chế.**"

    class Model:
        async def astream(self, messages):
            self.prompt = messages[0].content
            yield SimpleNamespace(text=text, response_metadata={})

    model = Model()

    async def collect():
        return [json.loads(line) async for line in stream(payload, model)]

    assert asyncio.run(collect()) == [{"type": "text", "delta": text}, {"type": "done"}]
    assert "tiêu đề nhỏ" in model.prompt and "danh sách" in model.prompt
    assert "văn bản thường" not in model.prompt


@pytest.mark.parametrize("finish_reason", ["stop", "length"])
def test_paper_summary_stream_distinguishes_completed_and_truncated_model_text(finish_reason):
    class Model:
        async def astream(self, messages):
            yield SimpleNamespace(text="Kết quả", response_metadata={})
            yield SimpleNamespace(text=" tìm bài.", response_metadata={})
            yield SimpleNamespace(text="", response_metadata={"finish_reason": finish_reason})

    request = PaperSummaryRequest(question="/papers", table="Bài mẫu", execution_note="1 bài.")
    async def collect():
        return [json.loads(line) async for line in stream_paper_summary(request, Model())]

    events = asyncio.run(collect())
    assert events[:2] == [
        {"type": "text", "delta": "Kết quả"},
        {"type": "text", "delta": " tìm bài."},
    ]
    assert events[2:] == ([{"type": "done"}] if finish_reason == "stop" else [])


@pytest.mark.parametrize("reference", ["E1", "E9"])
def test_research_report_stream_stops_before_an_unknown_reference(reference):
    class Model:
        async def astream(self, messages):
            yield SimpleNamespace(text="Nhận xét ", response_metadata={})
            yield SimpleNamespace(text=f"[{reference}]", response_metadata={})

    request = ReportRequest(question="/compare", section="matrix", snapshot="- **E1** Trích dẫn", execution_note="")
    async def collect():
        return [json.loads(line) async for line in stream_research_report(request, Model())]

    events = asyncio.run(collect())
    assert events[0] == {"type": "text", "delta": "Nhận xét "}
    if reference == "E1":
        assert events[1:] == [{"type": "text", "delta": "[E1]"}, {"type": "done"}]
    else:
        assert len(events) == 1
