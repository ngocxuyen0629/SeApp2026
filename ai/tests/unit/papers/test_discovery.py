import asyncio
import json

import httpx
import pytest
from pydantic import SecretStr, ValidationError

from app.core.config import settings
from app.papers.discovery import SourceRequest, discover
from app.papers.openalex import OpenAlexClient
from app.papers.semanticscholar import SemanticScholarClient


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


def test_benchmark_query_sends_cites_as_an_openalex_filter(monkeypatch):
    monkeypatch.setattr(settings, 'openalex_api_key', SecretStr('fixture-key'))

    def handler(request):
        assert request.headers['Authorization'] == 'Bearer fixture-key'
        assert request.url.params['search'] == '"SampleBench"~14~"evaluation"'
        assert request.url.params['filter'] == 'cites:W42'
        return httpx.Response(200, json={'results': []})

    transport(monkeypatch, handler)
    assert asyncio.run(OpenAlexClient().search('"SampleBench"~14~"evaluation" cites:W42')) == []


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


@pytest.mark.parametrize("openalex_id", ["W1", None])
def test_citation_neighborhood_requests_top_ten_in_both_directions(monkeypatch, openalex_id):
    calls = []

    def handler(request):
        calls.append(request)
        if request.url.path != "/works":
            assert request.url.path == "/works/https://doi.org/10.1234/seed"
            return httpx.Response(200, json={"id": "https://openalex.org/W1", "publication_year": 2019,
                                             "publication_date": "2019-08-15", "publication_date_precision": "day"})
        assert request.url.params["sort"] == "cited_by_count:desc"
        assert request.url.params["per_page"] == "10"
        start = 2 if request.url.params["filter"] == "cites:W1" else 20
        return httpx.Response(200, json={"results": [
            {"id": f"https://openalex.org/W{i}", "display_name": f"Paper {i}", "cited_by_count": 20 - i,
             "publication_year": 2020, "publication_date": "2020-01-01" if i % 2 == 0 else "2020-05-01",
             "publication_date_precision": "year" if i % 2 == 0 else "month"}
            for i in range(start, start + 11)
        ]})

    transport(monkeypatch, handler)
    stored_period = "2019-08" if openalex_id else None
    graph = asyncio.run(OpenAlexClient().citation_neighborhood(openalex_id, "10.1234/seed", None, stored_period, True))
    assert graph["paperId"] == "W1"
    assert graph["publicationPeriod"] == "2019-08"
    assert [row["id"] for row in graph["citations"]] == [f"W{i}" for i in range(2, 12)]
    assert [row["id"] for row in graph["references"]] == [f"W{i}" for i in range(20, 30)]
    assert {req.url.params["filter"] for req in calls if req.url.path == "/works"} == {"cites:W1", "cited_by:W1"}
    assert [row["publicationPeriod"] for row in graph["citations"][:2]] == ["2020", "2020-05"]
    assert len(calls) == (2 if openalex_id else 3)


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
