import asyncio
import json

import httpx
import pytest
from pydantic import ValidationError

from app.papers.openalex_client import OpenAlexClient
from app.papers.schemas import SourceRequest
from app.papers.semantic_scholar_client import SemanticScholarClient
from app.papers.workflow import discover


def transport(monkeypatch, handler):
    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client(transport=httpx.MockTransport(handler), **kwargs))


def test_doi_lookup_is_an_encoded_path_on_the_fixed_source_host(monkeypatch):
    def handler(request):
        assert request.url.host == "api.openalex.org"
        assert "%2F" in request.url.raw_path.decode()
        return httpx.Response(200, json={"id": "https://openalex.org/W1", "title": "Original title", "doi": "https://doi.org/10.1234/test"})
    transport(monkeypatch, handler)
    result = asyncio.run(discover(SourceRequest(action="get_paper_details", external_id="10.1234/test")))
    assert result[0].title == "Original title"
    assert result[0].doi == "10.1234/test"


@pytest.mark.parametrize("relation", ["citations", "references"])
def test_openalex_traversal_uses_the_correct_direction_and_bounded_requests(monkeypatch, relation):
    def handler(request):
        if request.url.path.endswith("/W1"):
            return httpx.Response(200, json={"id": "https://openalex.org/W1", "referenced_works": ["https://openalex.org/W2", "https://openalex.org/W3"]})
        assert request.url.params["per-page"] == "1"
        expected = "cites:W1" if relation == "citations" else "openalex_id:W2"
        assert request.url.params["filter"] == expected
        return httpx.Response(200, json={"results": [{"id": "https://openalex.org/W2", "title": "Related"}]})
    transport(monkeypatch, handler)
    result = asyncio.run(OpenAlexClient().related("W1", relation, 1))
    assert result[0].external_id == "W2"


@pytest.mark.parametrize("relation,field", [("citations", "citingPaper"), ("references", "citedPaper")])
def test_semantic_scholar_extracts_the_correct_nested_paper(monkeypatch, relation, field):
    def handler(request):
        assert request.url.path.endswith("/" + relation)
        assert request.url.params["limit"] == "2"
        assert request.headers["x-api-key"] == "synthetic-key"
        return httpx.Response(200, json={"data": [{field: {"paperId": "b"*40, "title": "Related"}}, {field: None}]})
    transport(monkeypatch, handler)
    result = asyncio.run(SemanticScholarClient(api_key="synthetic-key").related("a"*40, relation, 2))
    assert len(result) == 1 and result[0].title == "Related"


def test_recommendations_send_positive_and_negative_seeds_without_an_llm(monkeypatch):
    def handler(request):
        assert request.method == "POST"
        if request.url.path == "/graph/v1/paper/batch":
            assert json.loads(request.content) == {"ids": ["DOI:10.1234/good", "a"*40]}
            return httpx.Response(200, json=[{"paperId": "c"*40}, {"paperId": "a"*40}])
        assert request.url.path == "/recommendations/v1/papers/"
        assert request.url.params["limit"] == "1"
        assert json.loads(request.content) == {"positivePaperIds": ["c"*40], "negativePaperIds": ["a"*40]}
        return httpx.Response(200, json={"recommendedPapers": [{"paperId": "b"*40, "title": "Recommended"}, {"paperId": "c"*40}]})
    transport(monkeypatch, handler)
    result = asyncio.run(discover(SourceRequest(action="recommend_papers", provider="semanticscholar",
        positive_ids=["DOI:10.1234/good"], negative_ids=["a"*40], limit=1)))
    assert len(result) == 1 and result[0].title == "Recommended"


def test_unknown_doi_seed_does_not_issue_empty_or_invented_recommendations(monkeypatch):
    calls = []
    def handler(request):
        calls.append(request.url.path)
        return httpx.Response(200, json=[None])
    transport(monkeypatch, handler)
    with pytest.raises(LookupError):
        asyncio.run(SemanticScholarClient().recommend(["DOI:10.1234/missing"], [], 2))
    assert calls == ["/graph/v1/paper/batch"]


@pytest.mark.parametrize("body", [
    {"action": "get_paper_details", "external_id": "http://127.0.0.1/private"},
    {"action": "get_paper_details", "external_id": "W1?filter=anything"},
    {"action": "get_paper_details", "external_id": "../authors/A1"},
    {"action": "explore_citations", "external_id": "W1"},
    {"action": "explore_citations", "external_id": "W1", "relation": "citations", "limit": 51},
    {"action": "recommend_papers", "provider": "semanticscholar", "positive_ids": []},
    {"action": "recommend_papers", "provider": "semanticscholar", "positive_ids": ["a"*40], "negative_ids": ["a"*40]},
])
def test_invalid_identifiers_and_unbounded_requests_are_rejected(body):
    with pytest.raises(ValidationError):
        SourceRequest(**body)


def test_missing_source_paper_is_an_empty_lookup(monkeypatch):
    transport(monkeypatch, lambda _: httpx.Response(404))
    assert asyncio.run(discover(SourceRequest(action="get_paper_details", external_id="W1"))) == []
