import asyncio
import json
import socket
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.api import papers
from app.main import app


PATH = '/api/v1/papers/profile-benchmark-suggestions'
FIELDS = {
    'research_problem': {'status': 'CONFIRMED', 'value': 'Classify synthetic samples'},
    'context': {'status': 'CONFIRMED', 'value': 'Validation split of labeled examples'},
    'outcome_measure': {'status': 'CONFIRMED', 'value': 'Exact match accuracy'},
}
PROJECT = 'https://samplebench.example/'
PAPER = 'https://samplebench.example/publications/paper'
EVAL = 'https://samplebench.example/protocol/'
REPO = 'https://github.com/example/bench'
CODE = 'https://raw.githubusercontent.com/example/bench/main/dataset.py'
MENTION = 'https://aggregator.example/benchmarks'


def test_endpoint_requires_service_key_and_config(monkeypatch):
    monkeypatch.setattr(papers.settings, 'clarification_service_key', SecretStr('service'))
    client = TestClient(app)
    assert client.post(PATH, json={'fields': FIELDS}).status_code == 401
    from app.papers.profile_benchmark_suggestions import settings

    monkeypatch.setattr(settings, 'tavily_api_key', None)
    assert client.post(PATH, json={'fields': FIELDS}, headers={'x-service-key': 'service'}).status_code == 503


@pytest.mark.parametrize('mode', ['verified', 'paper_first', 'forged', 'no_task_proof',
                                 'task_only_in_later_source', 'task_only', 'unconfirmed', 'unavailable'])
def test_profile_benchmarks_require_verified_linked_evidence(monkeypatch, mode):
    from app.papers import profile_benchmark_suggestions as suggestions

    monkeypatch.setattr(papers.settings, 'clarification_service_key', SecretStr('service'))
    monkeypatch.setattr(suggestions.settings, 'tavily_api_key', SecretStr('tavily'))
    monkeypatch.setattr(suggestions.settings, 'llm_api_key', SecretStr('model'))
    monkeypatch.setattr(suggestions.settings, 'llm_base_url', 'https://llm.example')
    requests = []

    async def lookup(query):
        requests.append(('search', query))
        if mode == 'unavailable':
            raise suggestions.UpstreamFailure
        def rows(*urls):
            return [{'url': url, 'title': 'SampleBench', 'content': 'Official benchmark'} for url in urls]

        if query == 'synthetic sample classification validation exact match benchmark':
            return (rows(MENTION, PAPER, REPO, PROJECT, CODE)
                    if mode == 'paper_first' else rows(MENTION, REPO))
        if 'original paper' in query:
            return rows(PAPER, PROJECT, CODE)
        return []

    bodies = {
        PROJECT: f'<p>We evaluate by classifying synthetic samples.</p>'
                 f'<a href="{PAPER}">Citation</a><a href="{EVAL}">Evaluation</a>',
        PAPER: f'''<meta name="citation_title" content="Introducing SampleBench">
            <p>We introduce a benchmark for classifying synthetic samples.</p>
            <p>The benchmark contains a validation split of labeled examples.</p>
            <a href="{REPO}">{REPO}</a>''',
        REPO: f'<p>SampleBench</p><a href="{PROJECT}">Project website</a>'
              '<a href="/example/bench/blob/main/dataset.py">dataset.py</a>',
        CODE: '# SampleBench\nreturn predicted_label == reference_label',
    }

    async def fetch(client, url):
        requests.append(('source', url))
        if url in bodies:
            return url, 'text/html' if url != CODE else 'text/plain', bodies[url].encode()

    class Model:
        async def ainvoke(self, messages):
            payload = json.loads(messages[-1][1])
            if 'candidate' in payload:
                ids = {doc['url']: doc['id'] for doc in payload['documents']}
                output = {
                    'paper': {'doc': ids[PAPER], 'quote': 'Introducing SampleBench'},
                    'task': {'doc': ids[PROJECT] if mode == 'task_only_in_later_source' else ids[PAPER],
                             'quote': 'unrelated task' if mode == 'no_task_proof' else 'classifying synthetic samples'},
                    'data': None if mode == 'task_only' else {'doc': ids[PAPER], 'quote': 'validation split of labeled examples'},
                    'metric': None if mode == 'task_only' else {'doc': ids[CODE], 'quote': 'return predicted_label == reference_label'
                               if mode != 'forged' else 'return predicted_label == ground_truth'},
                    'reason': 'Khớp bài toán và cách chấm điểm.',
                }
            elif 'documents' in payload:
                output = {'benchmarks': [{'name': 'SampleBench', 'doc': 0, 'quote': 'SampleBench',
                                          'introduced_here': mode == 'paper_first'}]}
            elif 'results' in payload:
                output = {'scores': [{'rank': row['rank'], 'probability': 0.25 if row['rank'] == 1 else 0.9}
                                     for row in payload['results']]}
            else:
                output = {'query': 'synthetic sample classification validation exact match benchmark'}
            return SimpleNamespace(content=json.dumps(output))

    monkeypatch.setattr(suggestions, '_search', lookup)
    monkeypatch.setattr(suggestions.sources, 'fetch', fetch)
    monkeypatch.setattr(suggestions, 'create_chat_model', lambda **kwargs: Model())
    fields = dict(FIELDS)
    if mode == 'unconfirmed':
        fields['research_problem'] = {**fields['research_problem'], 'status': 'TENTATIVE'}
    if mode == 'task_only':
        fields = {'research_problem': fields['research_problem']}
    response = TestClient(app).post(PATH, json={'fields': fields}, headers={'x-service-key': 'service'})

    if mode == 'unconfirmed':
        assert response.status_code == 422
        assert requests == []
        return
    if mode == 'unavailable':
        assert response.status_code == 502
        return
    assert response.status_code == 200, response.text
    assert requests[0] == ('search', 'synthetic sample classification validation exact match benchmark')
    assert ('source', EVAL) not in requests
    assert ('source', CODE) in requests
    assert ('source', MENTION) not in requests
    if mode == 'paper_first':
        assert requests.index(('source', PAPER)) < requests.index(('source', REPO))
    if mode in ('no_task_proof', 'task_only_in_later_source'):
        assert response.json() == []
        return
    if mode in ('forged', 'task_only'):
        suggestion, = response.json()
        assert suggestion['originalPaperUrl'] == PAPER
        assert suggestion['evidence']['task']['quote'] == 'classifying synthetic samples'
        assert suggestion['evidence']['metric'] is None
        if mode == 'task_only':
            assert suggestion['evidence']['data'] is None
        else:
            assert suggestion['evidence']['data']['quote'] == 'validation split of labeled examples'
        assert len([1 for kind, _ in requests if kind == 'search']) == (3 if mode == 'forged' else 2)
        return
    assert len([1 for kind, _ in requests if kind == 'search']) == (1 if mode == 'paper_first' else 2)
    assert response.json() == [{
        'name': 'SampleBench', 'originalPaperUrl': PAPER, 'reason': 'Khớp bài toán và cách chấm điểm.',
        'evidence': {
            'task': {'url': PAPER, 'quote': 'classifying synthetic samples'},
            'data': {'url': PAPER, 'quote': 'validation split of labeled examples'},
            'metric': {'url': CODE, 'quote': 'return predicted_label == reference_label'},
        },
    }]


@pytest.mark.parametrize('can_read_evaluation', [True, False])
def test_suggests_multiple_benchmarks_from_a_relevant_evaluation_and_its_citations(monkeypatch, can_read_evaluation):
    from app.papers import profile_benchmark_suggestions as suggestions

    profile = {'research_problem': 'Classify synthetic samples', 'context': '', 'outcome_measure': ''}
    survey = 'https://papers.example/new-classifiers.pdf'
    first = 'https://papers.example/first-origin.pdf'
    second = 'https://archive.example/second-origin.pdf'
    unrelated = 'https://papers.example/unrelated.pdf'
    title = 'Corpus Construction for Sample Classification'
    task = 'We introduce a benchmark for classifying synthetic samples.'
    documents = {
        survey: suggestions.sources.Document(
            survey, f'We evaluate on FirstBench and SecondBench. [2] {title}.',
            [suggestions.sources.Link(first, 'FirstBench benchmark paper')], True),
        first: suggestions.sources.Document(first, f'Introducing FirstBench. {task}', [], True),
        second: suggestions.sources.Document(second, f'{title}. We introduce SecondBench. {task}', [], True),
    }
    discovered_urls = set()

    async def lookup(query):
        if query == 'synthetic sample classification benchmark':
            discovered_urls.update((survey, unrelated))
            return [{'url': survey, 'title': 'Synthetic sample evaluation', 'content': documents[survey].text},
                    {'url': unrelated, 'title': 'Physics', 'content': ''}]
        if 'FirstBench' in query:
            discovered_urls.add(first)
            return [{'url': first, 'title': 'Introducing FirstBench', 'content': ''}]
        if title in query:
            discovered_urls.add(second)
            return [{'url': second, 'title': title, 'content': 'Introducing SecondBench.'}]
        return []

    async def read(client, url):
        assert url != unrelated
        assert url in discovered_urls
        if url == survey and not can_read_evaluation:
            return None
        return documents.get(url)

    async def decide(_model, _instruction, payload):
        if 'candidate' in payload:
            name = payload['candidate']
            paper = {'FirstBench': first, 'SecondBench': second}[name]
            for doc in payload['documents']:
                if doc['url'] == paper:
                    quote = 'Introducing FirstBench' if name == 'FirstBench' else title
                    return {'paper': {'doc': doc['id'], 'quote': quote},
                            'task': {'doc': doc['id'], 'quote': task}, 'reason': 'Khớp bài toán.'}
            return {}
        if 'documents' in payload:
            return {'benchmarks': [
                {'name': 'FirstBench', 'doc': 0, 'quote': 'We evaluate on FirstBench and SecondBench.'},
                {'name': 'SecondBench', 'doc': 0, 'quote': 'We evaluate on FirstBench and SecondBench.',
                 'cited_title': title},
                {'name': 'InventedBench', 'doc': 0, 'quote': 'We evaluate on InventedBench.'},
            ]}
        if 'results' in payload:
            return {'scores': [{'rank': 1, 'probability': 0.58}, {'rank': 2, 'probability': 0.12}]}
        return {'query': 'synthetic sample classification benchmark'}

    monkeypatch.setattr(suggestions, '_search', lookup)
    monkeypatch.setattr(suggestions, '_decide', decide)
    monkeypatch.setattr(suggestions.sources, 'read', read)
    monkeypatch.setattr(suggestions, 'create_chat_model', lambda **_: object())
    results = asyncio.run(suggestions.suggest(profile))
    assert {item.name: item.originalPaperUrl for item in results} == {'FirstBench': first, 'SecondBench': second}


def test_source_fetch_pins_validated_address_and_blocks_private_redirect(monkeypatch):
    from app.papers import profile_benchmark_sources as sources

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


def test_paper_reader_does_not_build_an_arxiv_url_from_a_mirror(monkeypatch):
    from app.papers import profile_benchmark_sources as sources

    async def fetch(client, url):
        assert url == 'https://www.alphaxiv.org/abs/2001.00001v2'
        return url, 'text/html', b'<meta name="citation_title" content="The Original Paper">'

    monkeypatch.setattr(sources, 'fetch', fetch)
    doc = asyncio.run(sources.read(None, 'https://www.alphaxiv.org/abs/2001.00001v2'))
    assert doc.url == 'https://www.alphaxiv.org/abs/2001.00001v2'
    assert doc.paper


def test_code_reader_extracts_verbatim_source_from_the_returned_page(monkeypatch):
    from app.papers import profile_benchmark_sources as sources

    hit = 'https://github.com/benchmark/authors/blob/main/evaluate.py'
    lines = ['split = "validation"', 'return mean(scores)']
    payload = json.dumps({'payload': {'codeViewBlobLayoutRoute.StyledBlob': {'rawLines': lines}}})

    async def fetch(_client, url):
        assert url == hit
        return url, 'text/html', f'<script data-target="react-app.embeddedData">{payload}</script>'.encode()

    monkeypatch.setattr(sources, 'fetch', fetch)
    doc = asyncio.run(sources.read(None, hit))
    assert doc.url == hit
    assert doc.text == ' '.join(lines)


def test_paper_reader_recovers_a_project_url_printed_without_a_link():
    import pymupdf
    from app.papers import profile_benchmark_sources as sources

    with pymupdf.open() as pdf:
        page = pdf.new_page()
        page.insert_text((50, 50), 'The benchmark is available at www.samplebench.example.')
        assert not page.get_links()
        parsed = sources._parse('https://publication.example/actual.pdf', 'application/pdf', pdf.tobytes())
    assert parsed.links == [sources.Link('http://www.samplebench.example', 'www.samplebench.example')]


@pytest.mark.parametrize(('evaluated_split', 'url_reference'), [
    ('validation', False), ('validation', True), ('test', False),
])
def test_resolved_paper_can_pick_up_a_linked_validation_evaluator(monkeypatch, evaluated_split, url_reference):
    from app.papers import profile_benchmark_suggestions as suggestions

    profile = {'research_problem': 'Classify synthetic samples', 'context': '',
               'outcome_measure': 'Validation mean accuracy'}
    home = 'https://samplebench.example/'
    repo = 'https://github.com/authors/samplebench'
    evaluator = repo + '/blob/main/eval_accuracy.py'
    title = 'Introducing SampleBench'
    task = 'classifying synthetic samples'
    split = f'dataset = load_split("{evaluated_split}")'
    scoring = 'return mean(correct_predictions)'
    document = suggestions.sources.Document
    link = suggestions.sources.Link
    original = document(PAPER, f'{title}, a benchmark for {task}.', [link(home)], True)
    docs = {home: document(home, 'SampleBench project', [], False),
            repo: document(repo, 'Official evaluation scripts for SampleBench', [link(evaluator)], False),
            evaluator: document(evaluator, f'{split} {scoring}', [], False)}
    discovered = set()

    async def lookup(query):
        assert 'SampleBench' in query and 'evaluation' in query
        url = evaluator if 'eval_accuracy.py' in query else repo
        discovered.add(url)
        return [{'url': url, 'title': 'Official SampleBench scripts', 'content': ''}]

    async def read(url):
        assert url in discovered
        return docs[url]

    async def decide(_model, _instruction, payload):
        if 'metric_search' in payload:
            return {'query': 'SampleBench official evaluation eval_accuracy.py'}
        if 'metric_check' in payload:
            doc = next(doc for doc in payload['documents'] if doc['url'] == evaluator)
            return {'metric': {'doc': doc['url'] if url_reference else doc['id'], 'quote': scoring, 'split_quote': split},
                    'reason': 'Khớp bài toán và có script tính điểm trên validation.'}
        return {'paper': {'doc': 0, 'quote': title}, 'task': {'doc': 0, 'quote': task}, 'reason': 'Khớp bài toán.'}

    async def run():
        candidate = suggestions._Candidate('SampleBench', original, '', True)
        return await suggestions._resolve(None, profile, candidate, [original], read)

    monkeypatch.setattr(suggestions, '_search', lookup)
    monkeypatch.setattr(suggestions, '_decide', decide)
    suggestion = asyncio.run(run())
    assert suggestion.originalPaperUrl == PAPER
    assert evaluator in discovered
    if evaluated_split == 'validation':
        assert suggestion.evidence.metric.url == evaluator
        assert suggestion.evidence.metric.quote == scoring
    else:
        assert suggestion.evidence.metric is None


def test_tavily_lookup_uses_basic_snippets_only(monkeypatch):
    from app.papers import profile_benchmark_suggestions as suggestions

    monkeypatch.setattr(suggestions.settings, 'tavily_api_key', SecretStr('tavily'))

    def respond(request):
        assert request.url == 'https://api.tavily.com/search'
        assert request.headers['Authorization'] == 'Bearer tavily'
        assert json.loads(request.content) == {
            'query': 'synthetic classification benchmarks',
            'search_depth': 'basic',
            'max_results': 5,
            'exact_match': False,
            'include_answer': False,
            'include_raw_content': False,
        }
        return httpx.Response(200, json={'results': [
            {'url': REPO, 'title': 'SampleBench', 'content': 'Labels', 'raw_content': 'Discard this'},
        ]})

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: client(transport=httpx.MockTransport(respond), **kwargs))
    assert asyncio.run(suggestions._search('synthetic classification benchmarks')) == [
        {'url': REPO, 'title': 'SampleBench', 'content': 'Labels'},
    ]
