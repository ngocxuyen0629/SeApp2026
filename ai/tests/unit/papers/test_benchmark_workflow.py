import asyncio
import json
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi.testclient import TestClient
from openai import APIConnectionError
from pydantic import SecretStr

from app.api import papers
from app.main import app
from app.papers import benchmark_nodes as suggestions, origin_evidence, workflow
from app.papers.schemas import (
    BenchmarkOrigin, PaperMetadata, ProfileBenchmarkEvidence, ProfileBenchmarkQuote,
    ProfileBenchmarkRequest, ProfileBenchmarkSuggestion,
)


PATH = '/api/v1/papers/profile-benchmark-suggestions'
FIELDS = {'research_problem': {'status': 'CONFIRMED', 'value': 'Classify synthetic samples'}}


def test_endpoint_requires_service_key_and_config(monkeypatch):
    monkeypatch.setattr(papers.settings, 'clarification_service_key', SecretStr('service'))
    monkeypatch.setattr(workflow.settings, 'tavily_api_key', None)
    client = TestClient(app)
    assert client.post(PATH, json={'fields': FIELDS}).status_code == 401
    assert client.post(PATH, json={'fields': FIELDS}, headers={'x-service-key': 'service'}).status_code == 503


@pytest.fixture
def clef(monkeypatch):
    monkeypatch.setattr(suggestions.settings, 'cloudflare_account_id', 'account')
    monkeypatch.setattr(suggestions.settings, 'cloudflare_api_token', SecretStr('test'))
    ask = AsyncMock(return_value={'G0': {'choice': 'P0S0'}})
    monkeypatch.setattr(origin_evidence, '_ask_clef', ask)
    return ask


def test_suggestions_ground_benchmark_in_tavily_without_opening_documents(monkeypatch, clef):
    evidence = 'SampleBench evaluates classification of synthetic samples.'
    calls = []

    async def search(query, *, domains=()):
        calls.append(query)
        if len(calls) == 1:
            return [{'url': 'https://benchmark.example/', 'title': 'SampleBench', 'content': evidence}]
        assert 'arxiv.org' in domains
        return [{'url': 'https://arxiv.org/abs/2601.00001', 'title': 'SampleBench: A new task suite',
                 'content': 'We introduce SampleBench as a benchmark for synthetic samples.'}]

    async def decide(model, prompt, data, **kwargs):
        if not calls:
            assert data['research_problem'] == 'Classify synthetic samples'
            return {'query': 'benchmark synthetic sample classification'}
        if 'context' in data:
            return {'title': ''}
        assert 'Copy each name verbatim' in prompt
        assert 'preserving spelling, punctuation and version' in prompt
        return {'benchmarks': [
            {'name': 'SampleBench', 'source': 0, 'quote': evidence, 'reason': 'Khớp bài toán.'},
            {'name': 'SampleBench (SB)', 'source': 0, 'quote': evidence, 'reason': 'Unsupported alias'},
            {'name': 'InventedBench', 'source': 0, 'quote': 'InventedBench verifies every task.', 'reason': 'Invalid'},
        ]}

    async def lookup(identifier):
        assert identifier == 'doi:10.48550/arXiv.2601.00001'
        return PaperMetadata(source_provider='openalex', external_id='W123', title='SampleBench: A new task suite')

    monkeypatch.setattr(suggestions, 'create_chat_model', lambda **_: object())
    monkeypatch.setattr(suggestions, '_search', search)
    monkeypatch.setattr(suggestions, '_decide', decide)
    async def no_openalex_hits(self, params):
        assert params['search'] == 'SampleBench'
        return httpx.Response(200, request=httpx.Request('GET', 'https://api.openalex.org'),
                              json={'results': []})

    monkeypatch.setattr(suggestions.OpenAlexClient, 'search_upstream', no_openalex_hits)
    monkeypatch.setattr(suggestions._openalex, 'get', lookup)
    profile = ProfileBenchmarkRequest(fields=FIELDS).confirmed_profile()
    result = asyncio.run(workflow.suggest_benchmarks(profile))
    assert calls == ['benchmark synthetic sample classification', '"SampleBench"']
    assert [item.name for item in result] == ['SampleBench']
    assert result[0].evidence.task.quote == evidence
    assert result[0].origin.url == 'https://arxiv.org/abs/2601.00001'
    assert result[0].origin.openalexId == 'W123'


def test_suggestion_workflow_stops_if_tavily_returns_no_sources(monkeypatch):
    decide = AsyncMock(return_value={'query': 'synthetic benchmark'})
    search = AsyncMock(return_value=[])
    monkeypatch.setattr(suggestions, 'create_chat_model', lambda **_: object())
    monkeypatch.setattr(suggestions, '_decide', decide)
    monkeypatch.setattr(suggestions, '_search', search)

    assert asyncio.run(workflow.suggest_benchmarks({'research_problem': 'Classify synthetic samples'})) == []
    search.assert_awaited_once_with('synthetic benchmark')
    decide.assert_awaited_once()


@pytest.mark.parametrize("first_sources,first_accepted,expected_queries", [
    (True, True, ["synthetic classification benchmarks"]),
    (False, False, ["synthetic classification benchmarks", "planned benchmark"]),
    (True, False, ["synthetic classification benchmarks", "planned benchmark"]),
])
def test_reuses_query_then_plans_only_when_empty(monkeypatch, first_sources, first_accepted, expected_queries):
    hits = [{'url': 'https://example.org/paper', 'title': 'SampleBench',
             'content': 'SampleBench evaluates synthetic classification.'}]
    queries = []

    async def search(query, **kwargs):
        queries.append(query)
        return hits if first_sources or len(queries) > 1 else []

    async def decide(model, prompt, payload, **kwargs):
        if 'Write a concise English web query' in prompt:
            return {'query': 'planned benchmark'}
        if len(queries) == 1 and not first_accepted:
            return {'benchmarks': []}
        return {'benchmarks': [{'name': 'SampleBench', 'source': 0, 'quote': hits[0]['content'],
                                'reason': 'Matches the task'}]}

    monkeypatch.setattr(suggestions, 'create_chat_model', lambda **_: object())
    monkeypatch.setattr(suggestions, '_search', search)
    monkeypatch.setattr(suggestions, '_decide', decide)
    monkeypatch.setattr(suggestions, '_find_origins', AsyncMock())
    result = asyncio.run(workflow.suggest_benchmarks({'research_problem': 'Synthetic classification'},
                                                      'synthetic classification'))
    assert [item.name for item in result] == ['SampleBench']
    assert queries == expected_queries


def test_reuse_fallback_stops_after_one_empty_retry(monkeypatch):
    search = AsyncMock(return_value=[])
    decide = AsyncMock(return_value={'query': 'planned benchmark'})
    monkeypatch.setattr(suggestions, '_search', search)
    monkeypatch.setattr(suggestions, '_decide', decide)
    monkeypatch.setattr(suggestions, 'create_chat_model', lambda **_: object())
    assert asyncio.run(workflow.suggest_benchmarks({'research_problem': 'Synthetic classification'},
                                                   'synthetic classification')) == []
    assert search.await_count == 2
    decide.assert_awaited_once()


@pytest.mark.parametrize('query,expected', [('image classification benchmark', 'image classification benchmark'),
                                            ('https://example.org', ''), ('', '')])
def test_prepare_query(query, expected):
    assert suggestions.prepare_query({'search_query': query})['query'] == expected


def benchmark(name):
    return ProfileBenchmarkSuggestion(
        name=name, originalPaperUrl='https://example.org/', reason='Matches the task',
        evidence=ProfileBenchmarkEvidence(task=ProfileBenchmarkQuote(url='https://example.org/', quote=name)),
    )


def test_only_unresolved_benchmark_uses_tavily(monkeypatch, clef):
    async def decide(model, _, data, **kwargs):
        assert kwargs['can_fallback'] is False
        return {'title': data['name'] + ' Paper'}

    async def lookup(self, params):
        assert params['per_page'] == 5
        return httpx.Response(200, request=httpx.Request('GET', 'https://api.openalex.org'), json={
            'results': [{'id': 'https://openalex.org/W123', 'display_name': params['search'],
                         'abstract_inverted_index': {'We': [0], 'introduce': [1], 'Alpha.': [2]}}]})

    clef.side_effect = [{'G0': {'choice': 'P0S0'}, 'G1': {'choice': 'UNKNOWN'}}, {'G0': {'choice': 'P0S0'}}]
    search = AsyncMock(return_value=[{'url': 'https://arxiv.org/abs/2601.00001', 'title': 'Beta Paper',
                                      'content': 'We introduce Beta.'}])
    monkeypatch.setattr(suggestions, 'create_chat_model', lambda **_: object())
    monkeypatch.setattr(suggestions, '_decide', decide)
    monkeypatch.setattr(suggestions.OpenAlexClient, 'search_upstream', lookup)
    monkeypatch.setattr(suggestions, '_search', search)
    attach = AsyncMock()
    monkeypatch.setattr(suggestions, '_attach_openalex_id', attach)

    async def run():
        from langgraph.runtime import Runtime
        return await suggestions.verify_origins({'items': [benchmark('Alpha'), benchmark('Beta')]},
                                                Runtime(context=asyncio.get_running_loop().time() + 45))

    alpha, beta = asyncio.run(run())['items']
    assert alpha.origin.openalexId == 'W123'
    assert alpha.origin.title == 'Alpha Paper'
    assert beta.origin.title == 'Beta Paper'
    search.assert_awaited_once_with('"Beta Paper"', domains=suggestions._PAPER_DOMAINS)
    attach.assert_awaited_once_with(beta.origin)
    assert clef.await_args.args[0]['G0']['benchmark'] == 'Beta'


def test_missing_title_searches_openalex_by_benchmark_before_tavily(monkeypatch, clef):
    async def lookup(self, params):
        assert params['search'] == 'SampleBench'
        return httpx.Response(200, request=httpx.Request('GET', 'https://api.openalex.org'), json={
            'results': [{'id': 'https://openalex.org/W123', 'display_name': 'SampleBench: An evaluation suite',
                         'abstract_inverted_index': {'We': [0], 'introduce': [1], 'SampleBench.': [2]}}]})

    monkeypatch.setattr(suggestions, '_predict_title', AsyncMock(return_value=''))
    monkeypatch.setattr(suggestions.OpenAlexClient, 'search_upstream', lookup)
    fallback = AsyncMock()
    monkeypatch.setattr(suggestions, '_search', fallback)
    item = benchmark('SampleBench')
    asyncio.run(suggestions._find_origins([item]))
    assert item.origin.openalexId == 'W123'
    fallback.assert_not_awaited()


@pytest.mark.parametrize('choice', ['UNKNOWN', 'P9S0', [], None])
def test_unverified_title_is_never_an_origin(monkeypatch, clef, choice):
    item = benchmark('Alpha')
    monkeypatch.setattr(suggestions, '_predict_title', AsyncMock(return_value='Alpha Paper'))
    monkeypatch.setattr(suggestions.OpenAlexClient, 'search_upstream', AsyncMock(side_effect=httpx.ConnectError('offline')))
    search = AsyncMock(return_value=[{'title': 'Alpha Paper', 'url': 'https://arxiv.org/abs/2601.00001',
                                      'content': 'We use a variant of Alpha.'}])
    monkeypatch.setattr(suggestions, '_search', search)
    clef.return_value = {'G0': {'choice': choice}}
    asyncio.run(suggestions._find_origins([item]))
    clef.assert_awaited_once()
    assert item.origin is None


def test_missing_clef_keeps_suggestion_without_lookup(monkeypatch):
    monkeypatch.setattr(suggestions.settings, 'cloudflare_api_token', None)
    lookup = AsyncMock()
    monkeypatch.setattr(suggestions, '_predict_title', lookup)
    item = benchmark('Alpha')
    asyncio.run(suggestions._find_origins([item]))
    lookup.assert_not_awaited()
    assert item.origin is None


def test_retries_transient_llm_connection_error_once():
    from langchain_core.messages import AIMessage
    from types import SimpleNamespace

    cause = APIConnectionError(request=httpx.Request('POST', 'https://model.example'))
    invoke = AsyncMock(side_effect=[cause, AIMessage(content='{"query":"synthetic benchmark"}')])
    assert asyncio.run(suggestions._decide(SimpleNamespace(ainvoke=invoke), 'prompt', {}, retry=True)) == {
        'query': 'synthetic benchmark',
    }
    assert invoke.await_count == 2


def test_origin_with_no_doi_uses_semantic_scholar_title_match(monkeypatch):
    origin = BenchmarkOrigin(title='SampleBench: A new task suite', url='https://example.org/paper')

    async def request(_client, path, *, params):
        assert (path, params['query']) == ('/graph/v1/paper/search/match', origin.title)
        return httpx.Response(200, request=httpx.Request('GET', 'https://api.semanticscholar.org'), json={
            'data': [{'title': origin.title, 'externalIds': {'DOI': '10.1234/samplebench'}}],
        })

    async def lookup(identifier):
        assert identifier == 'doi:10.1234/samplebench'
        return PaperMetadata(source_provider='openalex', external_id='W456', title=origin.title)

    monkeypatch.setattr(suggestions._scholar, 'request', request)
    monkeypatch.setattr(suggestions._openalex, 'get', lookup)
    asyncio.run(suggestions._attach_openalex_id(origin))
    assert origin.openalexId == 'W456'
