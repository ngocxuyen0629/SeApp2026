import asyncio
from time import monotonic

import httpx
import pytest
from pydantic import SecretStr

from processed_pdf import ar5iv, open_access
from app.papers import gateway, search_nodes
from app.papers.schemas import ProfileSearchRequest
from app.papers.semantic_scholar_client import SemanticScholarClient
from app.papers.workflow import search_profile


def test_ar5iv_gateway_authenticates_clients_and_shares_one_paced_queue(monkeypatch):
    monkeypatch.setattr(gateway.settings, "scholar_gateway_url", "http://gateway")
    monkeypatch.setattr(gateway.settings, "clarification_service_key", SecretStr("test-key"))
    requests = []

    async def check():
        started, release = asyncio.Event(), asyncio.Event()

        async def upstream(request):
            identifier = request.url.path.rsplit("/", 1)[-1]
            requests.append((identifier, monotonic()))
            assert "X-Service-Key" not in request.headers
            if len(requests) == 1:
                started.set()
                await release.wait()
            return httpx.Response(200, headers={"Content-Type": "text/html"}, text=f"""
                <title>[{identifier}] Example</title><section id="S1" class="ltx_section">
                <h2>1 Methods</h2><p>A quotable passage.</p></section>""")

        client_class = httpx.AsyncClient
        gateway_transport = httpx.ASGITransport(app=gateway.app)
        async with gateway.lifespan(gateway.app), client_class(transport=gateway_transport) as client, \
                client_class(transport=httpx.MockTransport(upstream)) as upstream_client:
            gateway.app.state.scholar_http = upstream_client
            assert (await client.get("http://gateway/ar5iv/html?identifier=2105.15203")).status_code == 401
            assert (await client.get("http://gateway/ar5iv/html?identifier=2105.15203v2",
                                     headers={"X-Service-Key": "test-key"})).status_code == 400
            monkeypatch.setattr(ar5iv.httpx, "AsyncClient",
                                lambda **kwargs: client_class(transport=gateway_transport, **kwargs))

            first = asyncio.create_task(ar5iv.fetch_ar5iv("10.48550/arxiv.2105.15203", None, "Example"))
            await started.wait()
            second = asyncio.create_task(ar5iv.fetch_ar5iv(None, "https://arxiv.org/abs/1706.03762", "Example"))
            await asyncio.sleep(0)
            assert [identifier for identifier, _ in requests] == ["2105.15203"]
            release.set()
            assert all(result and result.sections[0].location == "HTML · 1 Methods"
                       for result in await asyncio.gather(first, second))

    asyncio.run(check())
    assert [identifier for identifier, _ in requests] == ["2105.15203", "1706.03762"]
    # MockTransport observes the request slightly after scheduling; Windows also quantizes its clock.
    assert requests[1][1] - requests[0][1] >= 0.97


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


@pytest.mark.parametrize("concurrency", [1, 3])
def test_openalex_gateway_limits_upstream_concurrency(monkeypatch, concurrency):
    monkeypatch.setattr(gateway.settings, "openalex_gateway_concurrency", concurrency)
    monkeypatch.setattr(gateway.settings, "clarification_service_key", SecretStr("test-key"))

    async def run():
        ready, release = asyncio.Event(), asyncio.Event()
        active = peak = 0

        async def upstream(params):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            if active == concurrency:
                ready.set()
            try:
                await release.wait()
                return httpx.Response(200, json={"results": []})
            finally:
                active -= 1

        monkeypatch.setattr(gateway._openalex, "search_upstream", upstream)
        async with gateway.lifespan(gateway.app), httpx.AsyncClient(transport=httpx.ASGITransport(app=gateway.app)) as client:
            calls = [asyncio.create_task(client.get("http://gateway/openalex/works",
                                                   headers={"X-Service-Key": "test-key"})) for _ in range(4)]
            try:
                await asyncio.wait_for(ready.wait(), timeout=2)
                assert active == concurrency
            finally:
                release.set()
                responses = await asyncio.gather(*calls)
            assert peak == concurrency
            assert all(response.status_code == 200 for response in responses)

    asyncio.run(run())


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


def test_arxiv_cooldown_queues_next_pdf_without_blocking_semantic_scholar(monkeypatch):
    monkeypatch.setattr(gateway.settings, "clarification_service_key", SecretStr("test-key"))
    monkeypatch.setattr(open_access, "_arxiv_next_start", 0)
    monkeypatch.setattr(open_access, "_arxiv_download", None)
    cooldown = 0.05
    monkeypatch.setattr(open_access, "_ARXIV_INTERVAL_SECONDS", cooldown)

    async def check():
        calls = []
        downloading, release = asyncio.Event(), asyncio.Event()
        first_finished = None

        async def download(_client, url, **_kwargs):
            nonlocal first_finished
            calls.append((url, monotonic()))
            if url.endswith("2401.04088"):
                downloading.set()
                await release.wait()
                first_finished = monotonic()
            return url, b"%PDF-test"

        async def scholar(*_args, **_kwargs):
            return httpx.Response(200, json={"data": []})

        monkeypatch.setattr(open_access, "_download", download)
        monkeypatch.setattr(gateway._scholar, "request_upstream", scholar)
        transport = httpx.ASGITransport(app=gateway.app)
        headers = {"X-Service-Key": "test-key"}
        async with gateway.lifespan(gateway.app), httpx.AsyncClient(
            transport=transport, base_url="http://gateway"
        ) as client:
            assert (await client.get("/arxiv/pdf", params={"identifier": "2401.04088"})).status_code == 401
            invalid = await client.get("/arxiv/pdf", headers=headers, params={"identifier": "https://arxiv.org/abs/2401.04088"})
            assert invalid.status_code == 400
            first = asyncio.create_task(client.get("/arxiv/pdf", headers=headers, params={"identifier": "2401.04088"}))
            await downloading.wait()
            second = asyncio.create_task(client.get("/arxiv/pdf", headers=headers, params={"identifier": "2310.10755"}))
            response = await client.get("/semantic-scholar", headers=headers, params={"path": "/graph/v1/paper/search"})
            assert response.status_code == 200
            assert len(calls) == 1
            release.set()
            responses = await asyncio.gather(first, second)
            assert [(r.status_code, r.content) for r in responses] == [(200, b"%PDF-test")] * 2
        assert calls[1][0].endswith("2310.10755")
        assert calls[1][1] - first_finished >= cooldown

    async def verify():
        async with asyncio.timeout(3):
            await check()

    asyncio.run(verify())


def test_arxiv_fallback_uses_gateway_when_configured(monkeypatch):
    monkeypatch.setattr(gateway.settings, "scholar_gateway_url", "http://gateway")
    monkeypatch.setattr(gateway.settings, "clarification_service_key", SecretStr("test-key"))

    def respond(request):
        assert request.url.path == "/arxiv/pdf"
        assert request.url.params["identifier"] == "hep-th/9901001v2"
        assert request.headers["X-Service-Key"] == "test-key"
        return httpx.Response(200, content=b"%PDF-test")

    client_class = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client_class(
        transport=httpx.MockTransport(respond), **kwargs))
    _, pdf = asyncio.run(open_access._fetch_arxiv("hep-th/9901001v2"))
    assert pdf == b"%PDF-test"
