import asyncio

import httpx
from pydantic import SecretStr

from app.papers import gateway, search_nodes
from app.papers.schemas import ProfileSearchRequest
from app.papers.semantic_scholar_client import SemanticScholarClient
from app.papers.workflow import search_profile


def test_gateway_serializes_search_clients_without_blocking_openalex(monkeypatch):
    monkeypatch.setattr(gateway.settings, "scholar_gateway_url", "http://gateway")
    monkeypatch.setattr(gateway.settings, "clarification_service_key", SecretStr("test-key"))
    calls = []

    async def check():
        started, release = asyncio.Event(), asyncio.Event()

        async def scholar_upstream(_client, path, *, params, method, body):
            query = dict(params)["query"]
            calls.append(query)
            if query == "first":
                started.set()
                await release.wait()
            if query == "second":
                assert (method, path, body) == (
                    "POST", "/graph/v1/paper/batch", {"ids": ["DOI:10.1000/test"]},
                )
            if query == "related":
                assert (method, path, body) == (
                    "GET", "/graph/v1/paper/DOI%3A10.1000%2Ftest/citations", None,
                )
            return httpx.Response(200, json={"data": [{"paperId": query, "title": query}]})

        async def openalex_upstream(params):
            calls.append(dict(params)["search"])
            return httpx.Response(200, json={"results": []})

        monkeypatch.setattr(gateway._scholar, "request_upstream", scholar_upstream)
        monkeypatch.setattr(gateway._openalex, "search_upstream", openalex_upstream)
        transport = httpx.ASGITransport(app=gateway.app)
        async with gateway.lifespan(gateway.app), httpx.AsyncClient(transport=transport) as client:
            assert (await client.get("http://gateway/openalex/works")).status_code == 401
            headers = {"X-Service-Key": "test-key"}
            invalid = await client.get("http://gateway/semantic-scholar", headers=headers,
                                       params={"path": "/graph/v1/paper/../other"})
            assert invalid.status_code == 400
            first = asyncio.create_task(SemanticScholarClient().request(
                client, "/graph/v1/paper/search", params={"query": "first"}))
            await started.wait()
            second = asyncio.create_task(client.post(
                "http://gateway/semantic-scholar", headers=headers,
                params={"path": "/graph/v1/paper/batch", "query": "second"}, json={"ids": ["DOI:10.1000/test"]},
            ))
            # This request can finish while the first is still holding the Semantic Scholar queue.
            response = await client.get("http://gateway/openalex/works", headers=headers, params={"search": "parallel"})
            assert response.status_code == 200
            assert calls == ["first", "parallel"]
            release.set()
            assert [response.status_code for response in await asyncio.gather(first, second)] == [200, 200]
            related = await client.get("http://gateway/semantic-scholar", headers=headers,
                                       params={"path": "/graph/v1/paper/DOI%3A10.1000%2Ftest/citations",
                                               "query": "related"})
            assert related.status_code == 200
            unsupported = await client.post("http://gateway/semantic-scholar", headers=headers,
                                            params={"path": "/graph/v1/paper/search"}, json={"ids": []})
            assert unsupported.status_code == 400

    async def verify():
        async with asyncio.timeout(3):
            await check()

    asyncio.run(verify())
    assert calls == ["first", "parallel", "second", "related"]


def test_profile_uses_openalex_after_gateway_rate_limit(monkeypatch):
    monkeypatch.setattr(gateway.settings, "scholar_gateway_url", "http://gateway")
    monkeypatch.setattr(gateway.settings, "clarification_service_key", SecretStr("test-key"))
    monkeypatch.setattr(search_nodes, "_scholar", SemanticScholarClient(api_key="upstream-secret"))

    calls = []

    def respond(request):
        assert request.headers["X-Service-Key"] == "test-key"
        assert "x-api-key" not in request.headers
        calls.append(request.url.path)
        if request.url.path == "/semantic-scholar":
            assert request.url.params["publicationDateOrYear"] == "2024-01-01:"
            return httpx.Response(429)
        assert request.url.params["search"] == "graph learning"
        assert request.url.params["filter"].startswith("to_publication_date:")
        assert "from_publication_date:2024-01-01" in request.url.params["filter"]
        return httpx.Response(200, json={"results": [
            {"id": "https://openalex.org/W123", "display_name": "A paper", "publication_year": 2025},
        ]})

    client_class = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client_class(
        transport=httpx.MockTransport(respond), **kwargs))
    results = asyncio.run(search_profile(ProfileSearchRequest(
        query="graph learning", cutoff="2024-01-01", fields={"search_scopes": {"relation": "single"}},
    )))
    assert [(paper.source_provider, paper.external_id) for paper in results] == [("openalex", "W123")]
    assert calls == ["/semantic-scholar", "/openalex/works"]
