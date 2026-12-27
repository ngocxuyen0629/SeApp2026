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
    ProfileBenchmarkEvidence, ProfileBenchmarkQuote,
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
    ask = AsyncMock(return_value={'G0': {'choice': 'P0'}})
    monkeypatch.setattr(origin_evidence, '_ask_clef', ask)
    return ask


def test_suggestions_ground_benchmark_in_tavily_without_opening_documents(monkeypatch, clef):
    evidence = 'SampleBench evaluates classification of synthetic samples.'
    calls = []

    async def search(query, *, domains=()):
        calls.append(query)
        return [{'url': 'https://benchmark.example/', 'title': 'SampleBench', 'content': evidence}]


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

    monkeypatch.setattr(suggestions, 'create_chat_model', lambda **_: object())
    monkeypatch.setattr(suggestions, '_search', search)
    monkeypatch.setattr(suggestions, '_decide', decide)
    async def no_openalex_hits(self, params):
        assert params['search'] == 'SampleBench'
        return httpx.Response(200, request=httpx.Request('GET', 'https://api.openalex.org'),
                              json={'results': []})

    monkeypatch.setattr(suggestions.OpenAlexClient, 'search_upstream', no_openalex_hits)
    profile = ProfileBenchmarkRequest(fields=FIELDS).confirmed_profile()
    result = asyncio.run(workflow.suggest_benchmarks(profile))
    assert calls == ['benchmark synthetic sample classification']
    assert [item.name for item in result] == ['SampleBench']
    assert result[0].evidence.task.quote == evidence
    assert result[0].origin is None
    clef.assert_not_awaited()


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


def test_unresolved_benchmark_is_kept_without_tavily(monkeypatch, clef):
    async def decide(model, instruction, data, **kwargs):
        assert model == 'cx/gpt-6-luna'
        assert data['context'] == 'Matches the task'
        assert data['source_excerpt'] == 'Source excerpt'
        assert 'original release' in instruction
        assert kwargs['can_fallback'] is False
        return {'title': data['name'] + ' Paper'}

    async def lookup(self, params):
        assert params['per_page'] == 10
        return httpx.Response(200, request=httpx.Request('GET', 'https://api.openalex.org'), json={
            'results': [{'id': 'https://openalex.org/W123', 'display_name': params['search'],
                         'abstract_inverted_index': {'We': [0], 'introduce': [1], 'Alpha.': [2]}}]})

    clef.side_effect = [{'G0': {'choice': 'P0'}}, {'G0': {'choice': 'UNKNOWN'}}]
    search = AsyncMock()
    monkeypatch.setattr(suggestions.settings, 'm3_benchmark_title_model', 'cx/gpt-6-luna')
    monkeypatch.setattr(suggestions, 'create_chat_model', lambda model, **_: model)
    monkeypatch.setattr(suggestions, '_decide', decide)
    monkeypatch.setattr(suggestions.OpenAlexClient, 'search_upstream', lookup)
    monkeypatch.setattr(suggestions, '_search', search)

    async def run():
        from langgraph.runtime import Runtime
        items = [benchmark('Alpha'), benchmark('Beta')]
        for item in items:
            item.evidence.task.quote = 'Source excerpt'
        return await suggestions.verify_origins({'items': items},
                                                Runtime(context=asyncio.get_running_loop().time() + 45))

    alpha, beta = asyncio.run(run())['items']
    assert alpha.origin.openalexId == 'W123'
    assert alpha.origin.title == 'Alpha Paper'
    assert beta.origin is None
    search.assert_not_awaited()
    assert clef.await_args.args[0]['G0']['benchmark'] == 'Beta'
    assert 'derived dataset' in clef.await_args.args[1]['G0']['instructions']


def test_missing_title_searches_openalex_by_benchmark(monkeypatch, clef):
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


@pytest.mark.parametrize('choice', ['UNKNOWN', 'P0S0', 'P9', [], None])
def test_unverified_title_is_never_an_origin(monkeypatch, clef, choice):
    item = benchmark('Alpha')
    monkeypatch.setattr(suggestions, '_predict_title', AsyncMock(return_value='Alpha Paper'))
    hits = [{'title': 'Alpha Paper', 'url': 'https://openalex.org/W123', 'openalexId': 'W123',
             'content': 'We use a variant of Alpha.'}]
    monkeypatch.setattr(suggestions, '_openalex_candidates', AsyncMock(return_value=hits))
    search = AsyncMock()
    monkeypatch.setattr(suggestions, '_search', search)
    clef.return_value = {'G0': {'choice': choice}}
    asyncio.run(suggestions._find_origins([item]))
    clef.assert_awaited_once()
    search.assert_not_awaited()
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


def test_all_ten_openalex_candidates_are_compared_once(monkeypatch, clef):
    hits = [{'title': f'Candidate {i}', 'url': f'https://openalex.org/W{i+1}',
             'openalexId': f'W{i+1}', 'content': '' if i == 9 else 'We introduce SampleBench.'} for i in range(10)]
    monkeypatch.setattr(suggestions, '_openalex_candidates', AsyncMock(return_value=hits))
    fallback = AsyncMock()
    monkeypatch.setattr(suggestions, '_search', fallback)
    clef.return_value = {'G0': {'choice': 'P5'}}
    item = benchmark('SampleBench')
    asyncio.run(suggestions._find_origins([item]))
    assert item.origin.openalexId == 'W6'
    clef.assert_awaited_once()
    groups, questions = clef.await_args.args
    assert len(groups['G0']['papers']) == 10
    assert set(questions['G0']['criteria']) == {'UNKNOWN', *(f'P{i}' for i in range(10))}
    assert groups['G0']['papers']['P5']['sentences'] == {'P5S0': 'We introduce SampleBench.'}
    fallback.assert_not_awaited()
