import asyncio

from app.papers import search_nodes as search
from app.papers.schemas import ProfileSearchRequest
from app.papers.workflow import search_profile


def test_profile_search_uses_each_scope_and_deduplicates(monkeypatch):
    async def scopes(profile, *, for_metadata):
        assert for_metadata and profile['fields']['topic'] == 'agents and planners separately'
        return [{'query': 'browser agents'}, {'query': 'decision planners'}]

    async def search_papers(query, limit, page, *, from_publication_date):
        rows = [('shared', 'Both topics'), (query, query)]
        return [search._scholar._to_metadata({'paperId': pid, 'title': title}) for pid, title in rows]

    monkeypatch.setattr(search, 'search_profiles', scopes)
    monkeypatch.setattr(search._scholar, 'search', search_papers)
    result = asyncio.run(search_profile(ProfileSearchRequest(
        query='starting query', fields={'topic': 'agents and planners separately'})))
    assert [paper.external_id for paper in result] == ['shared', 'browser agents', 'decision planners']


def test_confirmed_queries_reach_providers_unchanged(monkeypatch):
    import httpx

    q1, q2 = 'C++ retrieval, a;b & tiếng Việt', 'probabilistic decisions in RAG'

    async def unexpected(*args, **kwargs):
        raise AssertionError("Confirmed queries must not be rewritten")

    sent = {}

    async def scholar(client, path, *, params):
        query = params['query']
        sent[('semanticscholar', query)] = params['query']
        return httpx.Response(200, request=httpx.Request('GET', 'https://example.test'), json={'data': [{'paperId': 'one', 'title': 'First'}] if query == q1 else []})

    async def openalex(params):
        sent[('openalex', q2)] = params['search']
        return httpx.Response(200, request=httpx.Request('GET', 'https://example.test'), json={'results': []})

    monkeypatch.setattr(search._scholar, '_cache', {})
    monkeypatch.setattr(search, 'search_profiles', unexpected)
    monkeypatch.setattr(search._scholar, 'request', scholar)
    monkeypatch.setattr(search._openalex, 'search_upstream', openalex)
    monkeypatch.setattr(search.settings, 'scholar_gateway_url', '')
    request = ProfileSearchRequest(query=q1, queries=[q1, q2])
    result = asyncio.run(search_profile(request, include_attempts=True))
    assert sent == {('semanticscholar', q1): q1, ('semanticscholar', q2): q2, ('openalex', q2): q2}
    assert [(a.provider, a.query, a.status) for a in result.attempts] == [
        ('semanticscholar', q1, 'results'), ('semanticscholar', q2, 'empty'), ('openalex', q2, 'empty'),
    ]
    sent.clear()
    replay = asyncio.run(search_profile(request, include_attempts=True))
    assert [(a.query, a.status) for a in replay.attempts] == [
        (q1, 'cached'), (q2, 'cached'), (q2, 'empty'),
    ]
    assert sent == {('openalex', q2): q2}


def test_profile_search_ranks_joint_matches_and_removes_one_topic_matches(monkeypatch):
    from pydantic import SecretStr

    q = 'probabilistic decisions in retrieval-augmented generation'
    papers = [search._scholar._to_metadata({'paperId': key, 'title': title}) for key, title in (
        ('rag-only', 'A survey of retrieval-augmented generation'),
        ('decision-only', 'Bayesian decisions in a robotics controller'),
        ('related', 'Decision uncertainty within retrieval-based QA'),
        ('joint', 'Probabilistic action selection in retrieval-augmented generation'),
    )]

    async def provider(query, *_args, **_kwargs):
        assert query == q
        return papers

    async def model(_prompt, payload, **_kwargs):
        assert payload['queries'] == [q]
        assert [row['title'] for row in payload['papers']] == [paper.title for paper in papers]
        return {'assessments': [
            {'index': 0, 'match': 'partial'}, {'index': 1, 'match': 'partial'},
            {'index': 2, 'match': 'related'}, {'index': 3, 'match': 'direct'},
        ]}

    monkeypatch.setattr(search._scholar, 'search', provider)
    monkeypatch.setattr(search, '_json', model)
    monkeypatch.setattr(search.settings, 'llm_base_url', 'https://example.test')
    monkeypatch.setattr(search.settings, 'llm_api_key', SecretStr('fixture'))
    result = asyncio.run(search_profile(ProfileSearchRequest(query=q, queries=[q])))
    assert [paper.external_id for paper in result] == ['joint', 'related']


def test_manual_openalex_records_the_query_after_extracting_citation_filter(monkeypatch):
    import httpx
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api import papers

    async def openalex(params):
        assert params['search'] == 'C++ retrieval, a;b & tiếng Việt'
        assert params['filter'] == 'cites:W123'
        return httpx.Response(200, request=httpx.Request('GET', 'https://example.test'), json={'results': []})

    monkeypatch.setattr(search.settings, 'scholar_gateway_url', '')
    monkeypatch.setattr(papers._openalex, 'search_upstream', openalex)
    app = FastAPI()
    app.include_router(papers.router)
    with TestClient(app) as client:
        response = client.get('/api/v1/papers/search', params={
            'q': 'C++ retrieval, a;b & tiếng Việt cites:W123', 'include_attempts': 'true',
        })
    assert response.status_code == 200
    assert response.json() == {'papers': [], 'failed': False, 'attempts': [{
        'index': 0, 'provider': 'openalex', 'query': 'C++ retrieval, a;b & tiếng Việt',
        'status': 'empty', 'filters': {'filter': 'cites:W123'},
    }]}
