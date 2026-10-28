"""Unit tests for scholarly adapters and the AI-service contract."""
import json

from fastapi.testclient import TestClient

from app import main
from app.api import papers
from app.papers.models import PaperMetadata
from app.papers.openalex import OpenAlexClient, reconstruct_abstract
from app.papers.semanticscholar import SemanticScholarClient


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
