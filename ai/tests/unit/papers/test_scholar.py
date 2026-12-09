"""Unit tests for scholarly adapters and the AI-service contract."""
import asyncio
import json
from email.utils import formatdate

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app import main
from app.api import papers
from app.papers import semantic_scholar_client as semanticscholar
from app.papers import search_nodes
from app.papers.openalex_client import OpenAlexClient, reconstruct_abstract
from app.papers.schemas import PaperMetadata
from app.papers.semantic_scholar_client import SemanticScholarClient


def test_reconstruct_abstract():
    assert reconstruct_abstract({"Hello": [0], "world": [1]}) == "Hello world"
    assert reconstruct_abstract({"a": [0], "b": [2]}) == "a b"
    assert reconstruct_abstract(None) is None
    assert reconstruct_abstract({}) is None


def test_paper_metadata_serializes_camel_case():
    data = PaperMetadata(source_provider="openalex", external_id="W1", title="T").model_dump(
        by_alias=True
    )
    assert data["sourceProvider"] == "openalex"
    assert data["externalId"] == "W1"
    assert data["abstractText"] is None
    assert data["metadataJson"] is None


def test_openalex_normalize():
    work = {
        "id": "https://openalex.org/W123",
        "title": "A paper",
        "publication_year": 2024,
        "doi": "https://doi.org/10.1/abc",
        "cited_by_count": 7,
        "authorships": [
            {"author": {"display_name": "Alice"}},
            {"author": {"display_name": "Bob"}},
            {"author": {}},
        ],
        "primary_location": {
            "landing_page_url": "https://example.org/x",
            "source": {"display_name": "Journal"},
        },
        "abstract_inverted_index": {"Hi": [0], "there": [1]},
    }
    meta = OpenAlexClient()._to_metadata(work)
    assert meta.source_provider == "openalex"
    assert meta.external_id == "W123"
    assert meta.doi == "10.1/abc"
    assert meta.authors == ["Alice", "Bob"]
    assert meta.venue == "Journal"
    assert meta.abstract_text == "Hi there"
    assert meta.citation_count == 7
    assert json.loads(meta.metadata_json)["id"] == "https://openalex.org/W123"


def test_semantic_scholar_normalize_and_base_url():
    client = SemanticScholarClient(base_url="https://api.semanticscholar.org/graph/v1")
    assert client.base_url == "https://api.semanticscholar.org"

    paper = {
        "paperId": "abc",
        "title": "S2 paper",
        "year": 2025,
        "venue": "Conf",
        "externalIds": {"DOI": "10.2/xyz"},
        "url": "https://s2/abc",
        "abstract": "abstract",
        "citationCount": 3,
        "authors": [{"name": "Alice"}, {"name": "Bob"}],
    }
    meta = client._to_metadata(paper)
    assert meta.source_provider == "semanticscholar"
    assert meta.external_id == "abc"
    assert meta.doi == "10.2/xyz"
    assert meta.authors == ["Alice", "Bob"]
    assert meta.publication_year == 2025
    assert meta.citation_count == 3


@pytest.mark.parametrize(("external_ids", "doi"), [
    ({"ArXiv": "2212.04356"}, "10.48550/arXiv.2212.04356"),
    ({"ArXiv": "solv-int/9702001v2"}, "10.48550/arXiv.solv-int/9702001"),
    ({"DOI": "10.2/xyz", "ArXiv": "2212.04356"}, "10.2/xyz"),
    ({"ArXiv": "invalid"}, None),
])
def test_semantic_scholar_uses_verified_arxiv_id_when_doi_is_missing(external_ids, doi):
    paper = {"paperId": "abc", "title": "S2 paper", "externalIds": external_ids}
    meta = SemanticScholarClient()._to_metadata(paper)
    assert meta.doi == doi
    assert json.loads(meta.metadata_json)["externalIds"] == external_ids


def test_search_route_returns_camel_case(monkeypatch):
    async def fake_search(query, per_page=0, page=1):
        return [PaperMetadata(source_provider="openalex", external_id="W1", title="T")]

    monkeypatch.setattr(papers._openalex, "search", fake_search)
    client = TestClient(main.app)
    r = client.get(
        "/api/v1/papers/search",
        params={"q": "x", "provider": "openalex", "per_page": 1},
    )
    assert r.status_code == 200
    body = r.json()
    assert body[0]["sourceProvider"] == "openalex"
    assert body[0]["externalId"] == "W1"


def test_search_route_maps_upstream_error_to_502(monkeypatch):
    async def boom(query, per_page=0, page=1):
        raise RuntimeError("upstream down")

    monkeypatch.setattr(papers._openalex, "search", boom)
    client = TestClient(main.app)
    r = client.get("/api/v1/papers/search", params={"q": "x"})
    assert r.status_code == 502
    assert "scholarly search failed" in r.json()["detail"]


@pytest.fixture
def scholar_clock(monkeypatch):
    now = 0.0

    def clock():
        return now

    async def sleep(seconds):
        nonlocal now
        now += seconds

    monkeypatch.setattr(semanticscholar, "monotonic", clock)
    monkeypatch.setattr(semanticscholar.asyncio, "sleep", sleep)
    monkeypatch.setattr(semanticscholar, "_next_request", 0.0)
    return clock


@pytest.mark.parametrize(("outcomes", "status"), [
    ([httpx.ConnectError, 200], 200),
    ([httpx.ReadTimeout, 503, 200], 200),
    ([502, 502, 502], 502),
    ([401], 502),
])
def test_profile_search_retries_only_transient_failures(monkeypatch, scholar_clock, outcomes, status):
    queries = []
    attempts = []

    def respond(request):
        outcome = outcomes[len(queries)]
        queries.append(dict(request.url.params))
        attempts.append(scholar_clock())
        if isinstance(outcome, type):
            raise outcome("temporary provider failure", request=request)
        return httpx.Response(outcome, json={"data": [{"paperId": "recovered", "title": "A paper"}]})

    client_class = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client_class(
        transport=httpx.MockTransport(respond), **kwargs))
    monkeypatch.setattr(papers.settings, "clarification_service_key", SecretStr("test-key"))
    monkeypatch.setattr(search_nodes, "_scholar", SemanticScholarClient())
    if status == 502:
        async def unavailable(*args, **kwargs):
            raise httpx.ConnectError("OpenAlex is unavailable")

        monkeypatch.setattr(search_nodes._openalex, "search", unavailable)

    with TestClient(main.app) as client:
        response = client.post("/api/v1/papers/profile-search", headers={"X-Service-Key": "test-key"},
                               json={"query": "graph learning", "cutoff": "2024-01-01",
                                     "fields": {"search_scopes": {"relation": "single"}}})

    assert response.status_code == status
    if status == 200:
        assert [paper["externalId"] for paper in response.json()] == ["recovered"]
    assert len(queries) == len(outcomes)
    assert all(query == queries[0] for query in queries)
    assert queries[0]["publicationDateOrYear"] == "2024-01-01:"
    if len(attempts) > 1:
        assert attempts[1] - attempts[0] == pytest.approx(1.1)


@pytest.mark.parametrize("retry_after", ["6", formatdate(1_700_000_006, usegmt=True)])
def test_m3_search_uses_result_after_provider_cooldown(monkeypatch, scholar_clock, retry_after):
    monkeypatch.setattr(semanticscholar, "time", lambda: 1_700_000_000 + scholar_clock(), raising=False)
    attempts = []

    def respond(request):
        attempts.append(scholar_clock())
        if len(attempts) == 1:
            return httpx.Response(429, headers={"Retry-After": retry_after})
        return httpx.Response(200, json={"data": [{"paperId": "recovered"}]})

    async def search():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            response = await SemanticScholarClient().request(client, "/graph/v1/paper/search/bulk",
                                                               params={"query": "test"})
            return response.json()

    assert asyncio.run(search()) == {"data": [{"paperId": "recovered"}]}
    assert attempts == [0.0, 6.0]


def test_semantic_scholar_shares_backoff_across_requests(scholar_clock):
    attempts = []

    def respond(request):
        attempts.append((request.url.path, scholar_clock()))
        if request.url.path.endswith("/first"):
            return httpx.Response(429)
        return httpx.Response(200)

    async def search():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            with pytest.raises(httpx.RequestError):
                await SemanticScholarClient().request(client, "/first", params={})
            return await SemanticScholarClient().request(client, "/second", params={})

    assert asyncio.run(search()).status_code == 200
    assert [path for path, _ in attempts] == ["/first", "/first", "/first", "/second"]
    assert [seconds for _, seconds in attempts] == pytest.approx([0, 1.1, 3.3, 7.7])


def test_parallel_search_waits_for_the_same_provider_cooldown(monkeypatch, scholar_clock):
    attempts = []

    def respond(request):
        attempts.append((request.url.path, scholar_clock()))
        if len(attempts) == 1:
            return httpx.Response(429, headers={"Retry-After": "6"})
        return httpx.Response(200)

    async def search():
        sleeping, release = asyncio.Event(), asyncio.Event()
        advance_clock = asyncio.sleep

        async def sleep(seconds):
            sleeping.set()
            await release.wait()
            await advance_clock(seconds)

        monkeypatch.setattr(semanticscholar.asyncio, "sleep", sleep)
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            retry = asyncio.create_task(SemanticScholarClient().request(client, "/first", params={}))
            async with asyncio.timeout(1):
                await sleeping.wait()
            with pytest.raises(semanticscholar.SemanticScholarBusy):
                await SemanticScholarClient(timeout=3).request(client, "/parallel", params={})
            release.set()
            return await retry

    assert asyncio.run(search()).status_code == 200
    assert attempts == [("/first", 0), ("/first", 6)]


def test_search_route_reports_once_when_provider_cooldown_exceeds_budget(monkeypatch, scholar_clock):
    attempts = []

    def respond(request):
        attempts.append(scholar_clock())
        return httpx.Response(429, headers={"Retry-After": "60"})

    client_class = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client_class(
        transport=httpx.MockTransport(respond), **kwargs))

    with TestClient(main.app) as client:
        for query in ("A", "B"):
            response = client.get("/api/v1/papers/search", params={"q": query, "provider": "s2"})
            assert response.status_code == 503
            assert response.json()["detail"] == "Semantic Scholar is temporarily busy. Please try again shortly."

    assert attempts == [0.0]
