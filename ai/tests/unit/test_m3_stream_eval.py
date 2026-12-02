import httpx
import pytest

from evals.run_pipeline import run_case


class ReportStream(httpx.SyncByteStream):
    def __init__(self, ending):
        self.ending = ending

    def __iter__(self):
        yield b": connected\r\n\r\n"
        yield b'data: {"type":"text",\r\ndata: "delta":"First"}\r\n\r\n'
        yield self.ending


@pytest.mark.parametrize(("ending", "expected"), [
    (b'data: {"type":"done","turn":{"section":"papers"}}\n\n', "PASS"),
    (b'data: {"type":"done","turn":{"section":"papers"}}\n', "FAIL"),
    (b'data: {"type":"error"}\n\ndata: {"type":"done"}\n\n', "FAIL"),
    (b'data: {"type":"done"}\n\ndata: {"type":"done"}\n\n', "FAIL"),
])
def test_stream_eval_checks_sse_frames_and_completion(ending, expected):
    case = {"id": "M3-stream-test", "steps": [{
        "name": "read SSE",
        "service": "backend",
        "path": "/stream",
        "format": "sse",
        "checks": [
            {"path": "done", "op": "eq", "value": True},
            {"path": "final.turn.section", "op": "eq", "value": "papers"},
            {"path": "text", "op": "eq", "value": "First"},
        ],
    }]}
    transport = httpx.MockTransport(lambda request: httpx.Response(
        200, headers={"Content-Type": "text/event-stream; charset=utf-8"}, stream=ReportStream(ending),
    ))
    with httpx.Client(base_url="http://fixture", transport=transport) as client:
        result = run_case(case, {"backend": client})

    assert result["status"] == expected
    step = result["steps"][0]
    assert 0 <= step["response"]["first_event_ms"] <= step["response"]["first_text_ms"] <= step["duration_ms"]
    if expected == "PASS":
        assert step["response"]["first_text_ms"] <= step["response"]["done_ms"] <= step["duration_ms"]
