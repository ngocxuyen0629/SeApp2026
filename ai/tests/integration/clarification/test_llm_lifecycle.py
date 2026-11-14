import asyncio
from types import SimpleNamespace

from pydantic import SecretStr

from app.clarification.llm import GatewayLlmClient
from app.clarification.models import Settings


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
