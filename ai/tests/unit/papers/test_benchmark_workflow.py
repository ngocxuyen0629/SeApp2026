import asyncio
import json
import socket
from unittest.mock import AsyncMock

import httpx
from fastapi.testclient import TestClient
from openai import APIConnectionError
from pydantic import SecretStr

from app.api import papers
from app.main import app
from app.analysis import benchmark_documents as sources
from app.papers import benchmark_nodes as suggestions, workflow
from app.papers.schemas import BenchmarkOrigin, PaperMetadata, ProfileBenchmarkRequest


PATH = '/api/v1/papers/profile-benchmark-suggestions'
FIELDS = {'research_problem': {'status': 'CONFIRMED', 'value': 'Classify synthetic samples'}}


def test_endpoint_requires_service_key_and_config(monkeypatch):
    monkeypatch.setattr(papers.settings, 'clarification_service_key', SecretStr('service'))
    monkeypatch.setattr(workflow.settings, 'tavily_api_key', None)
    client = TestClient(app)
    assert client.post(PATH, json={'fields': FIELDS}).status_code == 401
    assert client.post(PATH, json={'fields': FIELDS}, headers={'x-service-key': 'service'}).status_code == 503


def test_suggestions_ground_benchmark_in_tavily_without_opening_documents(monkeypatch):
    evidence = 'SampleBench evaluates classification of synthetic samples.'
    calls = []

    async def search(query, *, domains=()):
        calls.append(query)
        if len(calls) == 1:
            return [{'url': 'https://benchmark.example/', 'title': 'SampleBench', 'content': evidence}]
        assert 'arxiv.org' in domains
        return [{'url': 'https://arxiv.org/abs/2601.00001', 'title': 'SampleBench: A new task suite',
                 'content': 'We introduce SampleBench as a benchmark for synthetic samples.'}]

    async def decide(model, prompt, data):
        if not calls:
            assert data['research_problem'] == 'Classify synthetic samples'
            return {'query': 'benchmark synthetic sample classification'}
        if len(calls) == 2:
            return {'origins': [{'benchmark': 0, 'source': 0, 'title': 'SampleBench: A new task suite',
                                 'quote': 'We introduce SampleBench as a benchmark for synthetic samples.'}]}
        return {'benchmarks': [
            {'name': 'SampleBench', 'source': 0, 'quote': evidence, 'reason': 'Khớp bài toán.'},
            {'name': 'InventedBench', 'source': 0, 'quote': 'InventedBench verifies every task.', 'reason': 'Invalid'},
        ]}

    async def lookup(identifier):
        assert identifier == 'doi:10.48550/arXiv.2601.00001'
        return PaperMetadata(source_provider='openalex', external_id='W123', title='SampleBench: A new task suite')

    monkeypatch.setattr(suggestions, 'create_chat_model', lambda **_: object())
    monkeypatch.setattr(suggestions, '_search', search)
    monkeypatch.setattr(suggestions, '_decide', decide)
    monkeypatch.setattr(suggestions._openalex, 'get', lookup)
    profile = ProfileBenchmarkRequest(fields=FIELDS).confirmed_profile()
    result = asyncio.run(workflow.suggest_benchmarks(profile))
    assert calls == ['benchmark synthetic sample classification', '"SampleBench" benchmark original paper']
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


def test_retries_transient_llm_connection_error_once(monkeypatch):
    calls = 0

    async def decide(*args):
        nonlocal calls
        calls += 1
        if calls == 1:
            cause = APIConnectionError(request=httpx.Request('POST', 'https://model.example'))
            raise suggestions.UpstreamFailure('Benchmark model request failed') from cause
        return {'query': 'synthetic benchmark'}

    monkeypatch.setattr(suggestions, '_decide', decide)
    assert asyncio.run(suggestions._model_step(None, 'query generation', 'prompt', {})) == {
        'query': 'synthetic benchmark',
    }
    assert calls == 2


def test_origin_with_no_doi_uses_semantic_scholar_title_match(monkeypatch):
    origin = BenchmarkOrigin(title='SampleBench: A new task suite', url='https://example.org/paper')

    async def request(_client, method, path, *, params):
        assert (method, path, params['query']) == ('GET', '/graph/v1/paper/search/match', origin.title)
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


def test_source_fetch_pins_validated_address_and_blocks_private_redirect(monkeypatch):
    def resolve(host, port, *args, **kwargs):
        assert host in ('benchmark.example', 'redirect.internal')
        ip = '1.1.1.1' if host == 'benchmark.example' else '127.0.0.1'
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, '', (ip, port))]

    def public_response(request):
        requests.append(request)
        assert request.url.host == '1.1.1.1'
        assert request.headers['host'] == 'benchmark.example'
        assert request.extensions['sni_hostname'] == 'benchmark.example'
        return httpx.Response(302, headers={'location': 'http://redirect.internal/admin'})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(public_response)) as client:
            return await sources.fetch(client, 'https://benchmark.example/project/')

    requests = []
    monkeypatch.setattr(socket, 'getaddrinfo', resolve)
    assert asyncio.run(run()) is None
    assert len(requests) == 1
