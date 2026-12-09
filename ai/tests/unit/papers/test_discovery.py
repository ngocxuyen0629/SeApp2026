import asyncio

import httpx
import pytest

from app.papers.openalex_client import OpenAlexClient


def transport(monkeypatch, handler):
    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client(transport=httpx.MockTransport(handler), **kwargs))


def test_doi_lookup_is_an_encoded_path_on_the_fixed_source_host(monkeypatch):
    def handler(request):
        assert request.url.host == "api.openalex.org"
        assert "%2F" in request.url.raw_path.decode()
        return httpx.Response(200, json={"id": "https://openalex.org/W1", "title": "Original title", "doi": "https://doi.org/10.1234/test"})
    transport(monkeypatch, handler)
    result = asyncio.run(OpenAlexClient().get("https://doi.org/10.1234/test"))
    assert result.title == "Original title"
    assert result.doi == "10.1234/test"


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


def test_similarity_neighborhood_finds_indirect_papers_and_keeps_citation_evidence(monkeypatch):
    def work(number, *references):
        return {"id": f"https://openalex.org/W{number}", "display_name": f"Paper {number}",
                "referenced_works": [f"https://openalex.org/W{target}" for target in references]}

    def handler(request):
        if request.url.path == "/works/W1":
            return httpx.Response(200, json=work(1, 2, 9))
        assert "referenced_works" in request.url.params["select"]
        rows = {
            "cites:W1": [work(3, 1, 4, 9)],
            "openalex_id:W2|W9": [work(2, 9), work(9)],
            "openalex_id:W4": [work(4, 9)],
        }
        return httpx.Response(200, json={"results": rows[request.url.params["filter"]]})

    transport(monkeypatch, handler)
    result = asyncio.run(OpenAlexClient().similarity_neighborhood("W1", None, None))
    graph = result["similarity"]
    assert graph["papers"][0]["id"] == "W1"
    assert "W4" in {paper["id"] for paper in graph["papers"]}
    edge = next(edge for edge in graph["edges"] if (edge["source"], edge["target"]) == ("W1", "W4"))
    assert (edge["sharedReferences"], edge["sharedCitations"]) == (1, 1)
    assert edge["score"] == pytest.approx(1 + 1 / 2 ** .5)
    assert {"source": "W3", "target": "W4"} in graph["citationEdges"]
    assert {"source": "W1", "target": "W4"} not in graph["citationEdges"]
