import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

from pydantic import SecretStr
import pytest

from app.core.errors import ApiProblem
from app.clarification.llm import GatewayLlmClient, LlmOutputError, PermanentLlmError
from app.clarification.models import Settings
from app.clarification.runtime import ApiRuntime


@pytest.mark.parametrize("metadata,error", [
    ({"status": "completed"}, None),
    ({"finish_reason": "tool_calls"}, None),
    ({}, ValueError),
    ({"status": "in_progress"}, ValueError),
    ({"status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}}, LlmOutputError),
    ({"status": "incomplete", "incomplete_details": {"reason": "content_filter"}}, PermanentLlmError),
])
def test_stream_requires_terminal_event_even_when_arguments_are_valid(monkeypatch, metadata, error):
    from langchain_core.messages import AIMessageChunk
    from unittest.mock import Mock

    async def stream(messages):
        yield AIMessageChunk(content="", tool_call_chunks=[
            {"name": "analyze_clarification", "args": "{}", "index": 0, "id": "call_1"}])
        yield AIMessageChunk(content="", response_metadata=metadata)

    model = Mock()
    model.bind.return_value.bind_tools.return_value.astream = stream
    monkeypatch.setattr("app.clarification.llm.create_chat_model", lambda **kwargs: model)
    monkeypatch.setattr("app.clarification.llm.validate_analysis", lambda data, _: data)
    client = GatewayLlmClient(Settings(api_key=SecretStr("test"), model="test"),
                              _test_base_url="http://127.0.0.1:1/v1",
                              http_client=Mock(), http_async_client=Mock(), on_event=lambda _: None)
    context = SimpleNamespace(phase="analyze", payload="{}", system_prompt="Test")
    if error:
        with pytest.raises(error):
            asyncio.run(client.analyze(context))
    else:
        assert asyncio.run(client.analyze(context)) == {}


def test_live_client_owns_and_closes_one_http_pool_per_event_loop(monkeypatch):
    settings = Settings(api_key=SecretStr("test"), model="test")

    class Pool:
        is_closed = False

        def close(self):
            self.is_closed = True

        async def aclose(self):
            self.is_closed = True

    def model_factory(**kwargs):
        return SimpleNamespace(**kwargs)

    monkeypatch.setattr("app.clarification.llm.create_chat_model", model_factory)
    monkeypatch.setattr("app.clarification.llm.httpx.Client", Pool)
    monkeypatch.setattr("app.clarification.llm.httpx.AsyncClient", Pool)

    async def create_and_close():
        client = GatewayLlmClient(settings, _test_base_url="http://127.0.0.1:1/v1")
        sync_pool = client.model.http_client
        async_pool = client.model.http_async_client
        await client.aclose()
        assert sync_pool.is_closed
        assert async_pool.is_closed
        return sync_pool, async_pool

    first = asyncio.run(create_and_close())
    second = asyncio.run(create_and_close())

    assert first[0] is not second[0]
    assert first[1] is not second[1]


def test_turns_reuse_connection_across_request_event_loops(monkeypatch, tmp_path):
    connections = []

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def setup(self):
            super().setup()
            connections.append(self.connection)

        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            body = json.dumps({
                "id": "test", "object": "chat.completion", "created": 0, "model": "test",
                "choices": [{"index": 0, "message": {"role": "assistant", "content": "{}"},
                             "finish_reason": "stop"}],
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            self.wfile.flush()

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    settings = Settings(api_key=SecretStr("test"), model="test",
                        base_url=f"http://127.0.0.1:{server.server_port}/v1")
    runtime = ApiRuntime(settings, tmp_path, "test")
    clients = []
    context = SimpleNamespace(phase="analyze", payload="{}", system_prompt="Test")
    monkeypatch.setattr("app.clarification.runtime.build_graph", lambda llm, *_: llm)
    monkeypatch.setattr("app.clarification.runtime.ClarificationService",
                        lambda llm, *_: SimpleNamespace(llm=llm))
    monkeypatch.setattr("app.clarification.llm.validate_analysis", lambda data, _: data)

    async def operation(service, _session):
        clients.append(service.llm)
        return await service.llm.analyze(context)

    async def run():
        async with runtime.lifespan(None):
            for i in range(3):
                assert await asyncio.to_thread(runtime.execute, None, None, operation, model=True) == {}
                if i == 0:
                    await asyncio.sleep(5.1)
            assert len(connections) == 1
            assert clients[0] is not clients[1]
            assert clients[0].http_async_client is clients[1].http_async_client
            assert not clients[0].http_async_client.is_closed
            assert await asyncio.gather(*[
                asyncio.to_thread(runtime.execute, None, None, operation, model=True)
                for _ in range(3)
            ]) == [{}, {}, {}]
        assert clients[0].http_async_client.is_closed
        assert clients[0].http_client.is_closed

    try:
        asyncio.run(run())
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_pooled_invocation_timeout_cancels_on_owner_loop(monkeypatch, tmp_path):
    settings = Settings(api_key=SecretStr("test"), model="test").model_copy(
        update={"timeout_seconds": 0.05}
    )
    runtime = ApiRuntime(settings, tmp_path, "test")
    store = SimpleNamespace(load=lambda _: None)
    session = SimpleNamespace(id="test")
    context = SimpleNamespace(phase="analyze", payload="{}", system_prompt="Test")
    monkeypatch.setattr("app.clarification.runtime.build_graph", lambda llm, *_: llm)
    monkeypatch.setattr("app.clarification.runtime.ClarificationService",
                        lambda llm, *_: SimpleNamespace(llm=llm))
    monkeypatch.setattr("app.clarification.llm.validate_analysis", lambda data, _: data)

    async def run():
        cancelled = asyncio.Event()
        owner_loop = asyncio.get_running_loop()

        class Model:
            calls = 0

            def bind(self, **_kwargs):
                return self

            def bind_tools(self, *_args, **_kwargs):
                return self

            async def ainvoke(self, _messages):
                assert asyncio.get_running_loop() is owner_loop
                self.calls += 1
                if self.calls == 1:
                    try:
                        await asyncio.sleep(10)
                    finally:
                        cancelled.set()
                return SimpleNamespace(usage_metadata={}, response_metadata={}, tool_calls=[], content="{}")

        model = Model()
        monkeypatch.setattr("app.clarification.llm.create_chat_model", lambda **_: model)

        async def operation(service, _session):
            return await service.llm.analyze(context)

        async with runtime.lifespan(None):
            with pytest.raises(ApiProblem) as error:
                await asyncio.to_thread(runtime.execute, store, session, operation, model=True)
            assert error.value.status == 504
            await asyncio.wait_for(cancelled.wait(), 1)
            assert not runtime.http_async_client.is_closed
            assert await asyncio.to_thread(runtime.execute, store, session, operation, model=True) == {}

    asyncio.run(run())
