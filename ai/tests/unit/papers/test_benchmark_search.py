import asyncio
from datetime import date
import json
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app import main
from app.api import papers
from app.papers import benchmark_models
from app.papers.benchmark_search import BenchmarkSearchResult
from app.papers.models import PaperMetadata


@pytest.fixture(autouse=True)
def keep_scope_resolution_offline(monkeypatch):
    monkeypatch.setattr(benchmark_models, 'search_profiles', lambda profile: asyncio.sleep(0, [profile]))


def test_benchmark_seed_uses_clef_flash_with_cloudflare_only(monkeypatch):
    from app.papers import benchmark_search as flow
    from app.papers.benchmark_models import BenchmarkPlan

    config = SimpleNamespace(cloudflare_account_id='test-account', cloudflare_api_token=SecretStr('test-token'))
    monkeypatch.setattr(flow, 'settings', config)
    monkeypatch.setattr(flow.models, 'settings', config)
    plan = BenchmarkPlan(name='GSM8K', seed_title='Original benchmark', task='Solve word problems',
                         terms=['word problems'], metrics=['accuracy'])
    calls = []

    async def propose(profile):
        return [plan]

    async def scholar(client, route, *, params):
        return {'data': [{'paperId': 'seed', 'title': plan.seed_title, 'citationCount': 42}]}

    async def search_group(client, plan, seed, profile, cutoff, state, *, pdf_client):
        calls.append(seed['id'])

    def respond(request):
        if request.url.host == 'paperswithcode.co':
            return httpx.Response(404)
        assert request.url.host == 'api.cloudflare.com'
        assert request.url.path.endswith('/@cf/cloudflare/clef-flash')
        body = json.loads(request.content)
        assert body['model'] == 'clef-flash'
        assert json.loads(body['state'])['papers']['P1']['citation_count'] == 42
        assert json.loads(body['state'])['profile'] == {'benchmark': 'GSM8K', 'task': 'Solve word problems'}
        assert 'introduces' in body['questions']['P1']['criteria']
        return httpx.Response(200, json={'result': {'answers': {'P1': {'choice': 'introduces'}}}})

    client = httpx.AsyncClient
    monkeypatch.setattr(flow.httpx, 'AsyncClient', lambda **options: client(transport=httpx.MockTransport(respond), **options))
    monkeypatch.setattr(flow.models, 'propose', propose)
    monkeypatch.setattr(flow, 'scholar', scholar)
    monkeypatch.setattr(flow, '_group', search_group)

    asyncio.run(flow.benchmark_search(flow.BenchmarkSearchRequest(query='word problems', originalIdea='Private idea')))

    assert calls == ['seed']


@pytest.mark.parametrize('failure_stage', ['verify', 'references'])
def test_graph_resume_keeps_completed_provider_calls(tmp_path, monkeypatch, failure_stage):
    from app.papers import benchmark_search as flow
    from app.papers.benchmark_models import BenchmarkPlan

    plan = BenchmarkPlan(name='Cityscapes Semantic Segmentation Benchmark',
                         seed_title='The Cityscapes Dataset for Semantic Urban Scene Understanding',
                         task='Semantic segmentation', terms=['segmentation'], metrics=['mIoU'])
    seed = flow.row_from({'paperId': 'source', 'title': plan.seed_title})
    candidate = flow.row_from({'paperId': 'candidate', 'title': 'A distinct Cityscapes paper'})
    visual_title = 'A visual Cityscapes paper'
    visual_url = 'https://arxiv.org/pdf/2501.12345#page=3'
    visual_result = flow.baseline.BaselineMeasurement(
        paper_title=visual_title, model='MetroNet', metric='mIoU', split='test', protocol='single scale',
        score='81.2', unit='%', source_url=visual_url, page=3, table='Table 2', quote='MetroNet | 81.2',
    )
    calls = []

    async def propose(profile):
        calls.append('propose')
        return [plan]

    async def confirm(client, proposed, profile):
        calls.append('confirm')
        return seed

    async def retrieve(client, canonical, seed, cutoff):
        assert canonical.name == 'Cityscapes'
        calls.append('retrieve')
        if failure_stage == 'references':
            return ['candidate'], {'candidate': candidate}
        return [], {}

    async def nominate(canonical, seed, profile, model):
        assert canonical.name == 'Cityscapes'
        calls.append(model)
        return []

    async def verify(client, canonical, rows, progress, **options):
        if rows or failure_stage == 'verify':
            calls.append('verify')
        if failure_stage == 'verify' and calls.count('verify') == 1:
            raise RuntimeError('temporary verifier failure')
        progress(rows, rows, {}, {})

    async def references(client, rows):
        calls.append('references')
        if calls.count('references') == 1:
            raise RuntimeError('temporary references failure')
        return {}

    async def leaders(client, pdf, canonical, seed, cutoff, state):
        assert canonical.name == 'Cityscapes'
        calls.append('sota')

    async def arxiv_leads(*args):
        return [('2501.12345', visual_title, date.today().isoformat(), '')] if failure_stage == 'references' else []

    async def read_baselines(*args):
        calls.append('visual baseline')
        return [visual_result]

    settings = flow.settings
    monkeypatch.setattr(settings, 'cloudflare_account_id', 'test-account')
    monkeypatch.setattr(settings, 'cloudflare_api_token', SecretStr('fixture'))
    monkeypatch.setattr(settings, 'm3_checkpoint_dir', tmp_path)
    monkeypatch.setattr(flow.catalog, 'discover', lambda _, plans: asyncio.sleep(0, plans))
    monkeypatch.setattr(flow.catalog, 'arxiv_abstract_leads', arxiv_leads)
    monkeypatch.setattr(flow.arxiv, 'download', lambda *args, **kwargs: asyncio.sleep(0, (visual_url, b'fixture')))
    monkeypatch.setattr(flow.baseline_vision, 'matches_pdf_title', lambda pdf, title: title == visual_title)
    monkeypatch.setattr(flow.baseline_vision, 'read_baselines', read_baselines)
    monkeypatch.setattr(flow.models, 'propose', propose)
    monkeypatch.setattr(flow.models, 'nominate', nominate)
    monkeypatch.setattr(flow, 'seed_for', confirm)
    monkeypatch.setattr(flow, 'retrieve', retrieve)
    monkeypatch.setattr(flow, 'verify', verify)
    monkeypatch.setattr(flow, 'references', references)
    monkeypatch.setattr(flow, '_search_sota', leaders)
    monkeypatch.setattr(flow, '_recover_sota', lambda *args: asyncio.sleep(0))
    monkeypatch.setattr(flow, '_read_full_text', lambda *args: asyncio.sleep(0))
    request = flow.BenchmarkSearchRequest(query='Street scene segmentation', runId=uuid4())

    with pytest.raises(ExceptionGroup) as failure:
        asyncio.run(flow.benchmark_search(request))
    assert failure.group_contains(RuntimeError, match='temporary .* failure')
    async def resume_twice():
        return await asyncio.gather(flow.benchmark_search(request), flow.benchmark_search(request))

    result, duplicate = asyncio.run(resume_twice())
    assert result == duplicate

    assert result.sota[0].benchmark == 'Cityscapes'
    assert calls.count('verify') == (2 if failure_stage == 'verify' else 1)
    assert all(calls.count(step) == 1 for step in ('propose', 'confirm', 'retrieve', 'sota', *flow.models.MODELS))
    if failure_stage == 'references':
        assert calls.count('visual baseline') == 1
        assert [item.results for item in result.baselines] == [[visual_result]]
        assert 'ARXIV:2501.12345' in result.verified
        assert 'ARXIV:2501.12345' in result.ranked


def test_graph_returns_completed_screening_on_search_timeout(monkeypatch):
    from app.papers import benchmark_search as flow
    from app.papers.benchmark_models import BenchmarkPlan

    plan = BenchmarkPlan(name='GSM8K', seed_title='Original', task='word problems', terms=['reasoning'], metrics=['accuracy'])
    seed = flow.row_from({'paperId': 'seed', 'title': plan.seed_title})
    row = flow.row_from({'paperId': 'paper', 'title': 'Word problems'})

    async def slow_verify(client, plan, rows, progress, **kwargs):
        progress([row], [row], {}, {})
        await asyncio.Event().wait()

    monkeypatch.setattr(flow.settings, 'cloudflare_account_id', 'fixture')
    monkeypatch.setattr(flow.settings, 'cloudflare_api_token', SecretStr('fixture'))
    monkeypatch.setattr(flow, '_RUN_SECONDS', 0.6)
    http_client = httpx.AsyncClient
    transport = httpx.MockTransport(lambda request: httpx.Response(500))
    monkeypatch.setattr(flow.httpx, 'AsyncClient', lambda **kwargs: http_client(transport=transport, **kwargs))
    monkeypatch.setattr(flow.models, 'propose', lambda *args: asyncio.sleep(0, [plan]))
    monkeypatch.setattr(flow.models, 'nominate', lambda *args: asyncio.sleep(0, []))
    monkeypatch.setattr(flow, 'seed_for', lambda *args: asyncio.sleep(0, seed))
    monkeypatch.setattr(flow, 'retrieve', lambda *args: asyncio.sleep(0, (['paper'], {'paper': row})))
    monkeypatch.setattr(flow, '_read_full_text', lambda *args: asyncio.sleep(0))
    monkeypatch.setattr(flow, '_search_sota', lambda *args: asyncio.sleep(0))
    monkeypatch.setattr(flow, 'verify', slow_verify)

    result = asyncio.run(flow.benchmark_search(flow.BenchmarkSearchRequest(query='word problems')))
    assert result.verified == result.ranked == ['paper']
    assert result.sota[0].origin_title == 'Original'


def test_graph_verifies_first_retrieval_lane_while_later_search_and_nomination_stall(monkeypatch):
    from app.papers import benchmark_search as flow

    plan = flow.models.BenchmarkPlan(name='GSM8K', seed_title='Original benchmark', task='word problems',
                                     terms=['word problems'], metrics=['accuracy'])
    seed = flow.row_from({'paperId': 'seed', 'title': plan.seed_title})
    first_raw = {'paperId': 'early', 'title': 'An early paper'}
    second = flow.row_from({'paperId': 'nominated', 'title': 'A nominated paper'})
    early_verified = asyncio.Event()
    stalled_retrieval = asyncio.Event()
    stalled_nomination = asyncio.Event()
    seen = []

    async def scholar(client, route, *, params=None, body=None):
        if route == '/paper/search/bulk' and params.get('sort') == 'publicationDate:desc':
            return {'data': [first_raw]}
        stalled_retrieval.set()
        await asyncio.Event().wait()

    async def nominate(plan, seed, profile, model):
        if model == flow.models.MODELS[0]:
            await early_verified.wait()
            return [flow.models.BibliographyEntry(title=row['title']) for row in (first_raw, second)]
        stalled_nomination.set()
        await asyncio.Event().wait()

    async def resolve(client, index, submissions):
        return [flow.row_from(first_raw), second], {}

    async def verify(client, plan, rows, progress, **kwargs):
        seen.extend(row['id'] for row in rows)
        if any(row['id'] == 'early' for row in rows):
            early_verified.set()
        progress(rows, rows, {}, {})

    monkeypatch.setattr(flow.settings, 'cloudflare_account_id', 'fixture')
    monkeypatch.setattr(flow.settings, 'cloudflare_api_token', SecretStr('fixture'))
    monkeypatch.setattr(flow, '_RUN_SECONDS', 2)
    monkeypatch.setattr(flow.catalog, 'discover', lambda _, plans: asyncio.sleep(0, plans))
    monkeypatch.setattr(flow.catalog, 'paper_ids', lambda *_: asyncio.sleep(0, []))
    monkeypatch.setattr(flow.models, 'propose', lambda *_: asyncio.sleep(0, [plan]))
    monkeypatch.setattr(flow.models, 'nominate', nominate)
    monkeypatch.setattr(flow, 'seed_for', lambda *_: asyncio.sleep(0, seed))
    monkeypatch.setattr(flow, 'scholar', scholar)
    monkeypatch.setattr(flow, 'resolve', resolve)
    monkeypatch.setattr(flow, 'verify', verify)
    monkeypatch.setattr(flow, '_search_sota', lambda *_: asyncio.sleep(0))

    result = asyncio.run(flow.benchmark_search(flow.BenchmarkSearchRequest(query='word problems')))
    assert stalled_retrieval.is_set() and stalled_nomination.is_set()
    assert seen == ['early', 'nominated']
    assert result.verified == result.ranked == seen


def test_completed_full_text_is_screened_before_a_stalled_read_is_cancelled(monkeypatch):
    from app.papers import benchmark_search as flow

    plan = flow.models.BenchmarkPlan(name='GSM8K', seed_title='Original benchmark', task='word problems',
                                     terms=['word problems'], metrics=['accuracy'])
    rows = [flow.row_from({'paperId': name, 'title': name, 'openAccessPdf': {'url': 'https://example.org/test.pdf'}})
            for name in ('complete', 'stalled')]
    cancelled = asyncio.Event()
    snapshots = []

    async def read(row, *args):
        if row['id'] == 'complete':
            return ('https://example.org/test.pdf', 'evidence', [])
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    def evidence(row, plan, document):
        if document:
            return {'field': 'pdf', 'text': 'We evaluate our word problems method on the GSM8K test set and achieve 81.5% accuracy.'}, None
        return None, None

    def publish(candidates, verified, proof, excerpts):
        if verified:
            assert not cancelled.is_set()
            snapshots.append(([r['id'] for r in verified], proof['complete']['field']))

    monkeypatch.setattr(flow, '_read_full_text', read)
    monkeypatch.setattr(flow, '_paper_evidence', evidence)
    with pytest.raises(TimeoutError):
        asyncio.run(asyncio.wait_for(flow.verify(None, plan, rows, publish), .2))

    assert snapshots == [(['complete'], 'pdf')]
    assert cancelled.is_set()


def test_inconclusive_full_text_reaches_clef_while_another_source_is_stalled(monkeypatch):
    from app.papers import benchmark_search as flow

    plan = flow.models.BenchmarkPlan(name='GSM8K', seed_title='Original benchmark', task='word problems',
                                     terms=['word problems'], metrics=['accuracy'])
    rows = [flow.row_from({'paperId': name, 'title': name, 'openAccessPdf': {'url': 'https://example.org/test.pdf'}})
            for name in ('complete', 'stalled')]
    cancelled = asyncio.Event()
    verified = []

    async def read(row, *args):
        if row['id'] == 'complete':
            return ('https://example.org/test.pdf', 'evidence', [])
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    def evidence(row, plan, document):
        return None, ({'text': 'Our experiments use the GSM8K evaluation suite.'} if document else None)

    async def judge(client, batch, instruction, criteria):
        assert not cancelled.is_set()
        assert [row['id'] for row in batch] == ['complete']
        return {'complete': ('reports_results', None)}

    monkeypatch.setattr(flow, '_read_full_text', read)
    monkeypatch.setattr(flow, '_paper_evidence', evidence)
    monkeypatch.setattr(flow.models, 'decide', judge)
    with pytest.raises(TimeoutError):
        asyncio.run(asyncio.wait_for(flow.verify(None, plan, rows, lambda _, rows, *rest: verified.extend(rows)), .2))

    assert [row['id'] for row in verified] == ['complete']
    assert cancelled.is_set()


def test_gateway_call_does_not_depend_on_external_tracing(monkeypatch):
    from langsmith import tracing_context
    from langsmith.utils import tracing_is_enabled

    from app.papers import benchmark_models

    async def invoke(_messages):
        if tracing_is_enabled():
            raise RuntimeError('external tracer unavailable')
        return SimpleNamespace(content='{"benchmarks": []}')

    monkeypatch.setattr(benchmark_models, 'create_chat_model',
                        lambda **_: SimpleNamespace(ainvoke=invoke))
    with tracing_context(enabled=True):
        result = asyncio.run(benchmark_models._json('Select a benchmark', {}))
        assert tracing_is_enabled()
    assert result == {'benchmarks': []}


def test_sol_timeout_identifies_nomination_stage_and_run(monkeypatch, caplog):
    from app.papers import benchmark_models as models, benchmark_trace as trace

    async def timeout(_messages):
        raise TimeoutError

    monkeypatch.setattr(models, 'create_chat_model', lambda **_: SimpleNamespace(ainvoke=timeout))
    token = trace.run_id.set('run-test')
    try:
        plan = SimpleNamespace(name='WebArena', task='Evaluate web agents')
        assert asyncio.run(models.nominate(plan, {'title': 'WebArena'}, {}, models.MODELS[1])) == []
    finally:
        trace.run_id.reset(token)
    assert 'run=run-test stage=nominate_papers benchmark=WebArena model=cx/gpt-6.2-sol' in caplog.text
    assert 'budget_seconds=70' in caplog.text and 'error=TimeoutError' in caplog.text


def test_official_test_verification_uses_author_table_scope_and_never_accepts_clef_only(monkeypatch):
    from app.papers import benchmark_search as flow

    plan = flow.models.BenchmarkPlan(name='DocVQA', seed_title='DocVQA: A Dataset for VQA on Document Images',
                                     task='Single-document visual question answering',
                                     terms=['document understanding'], metrics=['ANLS'])
    # arXiv 2611.20856 §4.1, 2502.13923 Table 5, 2504.10479 Table 3.
    synapse = ('For DocVQA, we use 534 questions from the official validation split, '
               'divided into 107 repair tests, 53 validation tests, and 374 held-out test questions. '
               'Synapse converts each answer to pass or fail with an ANLS threshold of 0.999.')
    papers = [
        ('synapse', 'Synapse: Optimizing Natural-Language Agent Skills through Program Repair',
         synapse + ' We report ANLS 90.64 on DocVQA test set for document understanding.',
         ['Model Name', 'DocVQA (test)'], ['Synapse-8B', '90.64']),
        ('qwen', 'Qwen2.5-VL Technical Report', 'We evaluated our models across public benchmarks.',
         ['Datasets', 'Qwen2.5-VL 72B', 'Qwen2.5-VL 7B', 'GPT 4o'], ['DocVQA test', '96.4', '95.7', '91.1']),
        ('intern', 'InternVL3: Exploring Advanced Training and Test-Time Recipes for Open-Source Multimodal Models',
         'We report our multimodal results.', ['Model Name', 'DocVQA (test)', 'InfoVQA (test)'],
         ['InternVL3-8B', '92.7', '76.8']),
        ('copy', 'A comparison of models', 'We compare DocVQA scores.',
         ['Model Name', 'DocVQA (test)'], ['InternVL3-8B [19]', '92.7']),
        ('metric', 'MethodABC: evaluating document understanding', 'We report DocVQA results.',
         ['Model Name', 'DocVQA (test) exact match'], ['MethodABC-8B', '92.7']),
        ('local', 'MethodABC: evaluating document understanding', 'We report DocVQA results.',
         ['Model Name', 'DocVQA (held-out test)'], ['MethodABC-8B', '92.7']),
        ('partition', 'MethodABC: evaluating document understanding',
         'We split the DocVQA validation set into training and test sets.',
         ['Model Name', 'DocVQA (test)'], ['MethodABC-8B', '92.7']),
        ('size', 'MethodABC: evaluating document understanding', 'We report DocVQA results.',
         ['Model Name', 'DocVQA (test)'], ['MethodABC-72B', '92.7']),
    ]
    rows = [flow.row_from({'paperId': key, 'title': title, 'abstract': 'An evaluation using DocVQA.'})
            for key, title, *_ in papers]
    docs = {key: (f'https://example.org/{key}', text,
                  [{'caption': 'Table 5: Performance on document understanding benchmarks.', 'page': None,
                    'rows': [header, row]}]) for key, _, text, header, row in papers}
    published = []

    async def read(row, *_args, **_kwargs):
        return docs[row['id']]

    async def judge(client, batch, *_args):
        return {row['id']: ('reports_results', None) for row in batch}

    monkeypatch.setattr(flow, '_read_full_text', read)
    monkeypatch.setattr(flow.models, 'decide', judge)

    async def run():
        def collect(candidates, verified, proof, _):
            published.append(([row['id'] for row in candidates], [row['id'] for row in verified], proof))
        await flow.verify(None, plan, rows, collect, pdf_client=True, official_origin='2007.00398',
                          model_sizes=flow.requested_model_size_range('roughly 7B to 9B vision-language models'))

    asyncio.run(run())
    assert published[0][1] == []
    assert published[-1][0] == ['synapse', 'qwen', 'intern', 'copy', 'metric', 'local', 'partition', 'size']
    assert published[-1][1] == ['qwen', 'intern']
    for key, expected in [('qwen', '95.7'), ('intern', '92.7')]:
        proof = published[-1][2][key]
        assert proof['metric_values'] == {'ANLS': expected}
        assert proof['url'] == f'https://example.org/{key}'
        assert proof['protocol_source_urls'] == ['https://arxiv.org/html/2007.00398#S5.SS1']

    _, verified, evidence = published[-1]
    response = flow._result([(plan, {'candidates': rows, 'verified': [row for row in rows if row['id'] in verified],
                                     'proof': evidence})], 10)
    annotation = json.loads(response.candidates[1].metadata_json)['m3Benchmarks'][0]
    assert annotation['sourceUrl'] == 'https://example.org/qwen'
    assert annotation['metricValues'] == {'ANLS': '95.7'}
    assert annotation['protocolSourceUrls'] == ['https://arxiv.org/html/2007.00398#S5.SS1']
    assert response.sota == []
    assert [(item.model, item.split, item.metric, item.score, item.protocol)
            for item in response.baselines[0].results] == [
                ('Qwen2.5-VL 7B', 'test', 'ANLS', '95.7', 'Official test'),
                ('InternVL3-8B', 'test', 'ANLS', '92.7', 'Official test'),
            ]
    assert response.baselines[0].results[0].source_url == 'https://example.org/qwen'


def test_generic_baselines_keep_documented_protocols_and_filter_precise_dates():
    from app.papers import benchmark_search as flow

    plan = flow.models.BenchmarkPlan(name='CedarSet', seed_title='Cedar benchmark', task='Semantic segmentation',
                                     terms=['semantic segmentation'], metrics=['mIoU'])
    matching = 'Semantic segmentation results on CedarSet using the official evaluation protocol.'
    separate = 'Semantic segmentation on CedarSet without using extra training data.'
    structured = [
        {'caption': f'Table {index}. {caption}', 'page': index,
         'rows': [['Model', 'Test mIoU'], ['CedarNet (Ours)', '83.5%'], ['OtherNet', '84.0%']]}
        for index, caption in enumerate((matching, separate), start=1)
    ]
    url = 'https://example.org/cedar'
    rows = [flow.row_from({'paperId': key, 'title': f'CedarNet {key}', 'publicationDate': published})
            for key, published in [('recent', '2025-02-01'), ('undated', None), ('older', '2024-04-15')]]
    proofs = {row['id']: flow._paper_evidence(row, plan, (url, matching, structured))[0] for row in rows}
    response = flow._result([(plan, {'candidates': rows, 'verified': rows[1:], 'proof': proofs,
                                     'baseline_cutoff': '2025-01-01'})], 10)
    assert response.verified == ['undated', 'older']
    results = response.baselines[0].results
    assert [(item.model, item.score, item.unit, item.table, item.page) for item in results] == [
        ('CedarNet', '83.5', '%', 'Table 1', 1), ('CedarNet', '83.5', '%', 'Table 2', 2),
    ]
    assert len({item.protocol for item in results}) == 2
    assert all(item.paper_title == 'CedarNet recent' and item.source_url == f'{url}#page={item.page}' for item in results)


def test_baseline_scope_has_documented_recent_default_and_respects_all_history(monkeypatch):
    from app.papers import benchmark_baseline as flow

    class Day(date):
        @classmethod
        def today(cls):
            return cls(2026, 12, 2)

    monkeypatch.setattr(flow, 'date', Day)
    assert flow.date_cutoff(date(2025, 1, 1), 'any year') == '2025-01-01'
    assert flow.date_cutoff(None, 'find baselines across all years') is None
    assert flow.date_cutoff(None, 'find recent baselines') == '2023-12-02'
    assert flow.date_supported('2025-01-01', None) is False


def test_baselines_keep_source_verified_sota_observations_even_without_a_rank():
    from app.papers import benchmark_search as flow

    plan = flow.models.BenchmarkPlan(name='CedarSet', seed_title='Cedar benchmark', task='Semantic segmentation',
                                     terms=['semantic segmentation'], metrics=['mIoU'])
    verified = flow.sota.RankedResult(
        paper_title='CedarNet', source_url='https://example.org/paper.pdf', page=5,
        publication_date=date(2025, 2, 1), cites_origin=True, model='CedarNet', metric='mIoU', split='test',
        protocol='using the official evaluation protocol', score='83.5', unit='%', direction='higher',
        quote='Table 4. CedarNet scored 83.5% test mIoU on CedarSet.', protocol_quote='official evaluation protocol',
    )
    abstract_only = verified.model_copy(update={'source_url': 'https://www.semanticscholar.org/paper/unlinked',
                                               'paper_title': 'Abstract-only evaluation'})
    state = {'baseline_cutoff': '2025-01-01', 'sota': flow.sota.snapshot(plan, None),
             'baseline_observations': []}
    flow.baseline.publish_observations(state['baseline_observations'], [verified, abstract_only], state['baseline_cutoff'])
    flow.baseline.publish_observations(state['baseline_observations'], [verified], state['baseline_cutoff'])
    result = flow._result([(plan, state)], 10)
    assert not result.sota[0].results
    assert [(row.paper_title, row.table, row.page) for row in result.baselines[0].results] == [('CedarNet', 'Table 4', 5)]


def test_profile_search_returns_ordered_normalized_metadata(monkeypatch):
    async def search(request):
        assert request.query == 'word problem solving'
        assert request.fields['goal'] == 'evaluate reasoning'
        return BenchmarkSearchResult(candidates=[
            PaperMetadata(source_provider='semanticscholar', external_id=str(i), title=f'Paper {i}') for i in (2, 7, 8)
        ], verified=['2', '7'], ranked=['7', '2'])

    monkeypatch.setattr(papers, 'benchmark_search', search)
    monkeypatch.setattr(papers.settings, 'clarification_service_key', SecretStr('internal-test'))
    client = TestClient(main.app)
    payload = {
        'query': 'word problem solving', 'fields': {'goal': 'evaluate reasoning'}, 'limit': 10,
    }
    assert client.post('/api/v1/papers/benchmark-search', json=payload).status_code == 401
    response = client.post('/api/v1/papers/benchmark-search', json=payload, headers={'X-Service-Key': 'internal-test'})

    assert response.status_code == 200
    assert [row['externalId'] for row in response.json()['candidates']] == ['2', '7', '8']
    assert response.json()['verified'] == ['2', '7']
    assert response.json()['ranked'] == ['7', '2']


def test_benchmark_options_can_round_trip_to_the_search_stream(monkeypatch):
    from app.papers.benchmark_search import BenchmarkChoice

    choice = BenchmarkChoice(
        plan=benchmark_models.BenchmarkPlan(name='GSM8K', seed_title='Original benchmark',
                                            task='Solve word problems', terms=['arithmetic'], metrics=['accuracy']),
        query='recent math reasoning papers', scope='math reasoning', survey=True,
        fields={'goal': 'evaluate reasoning'},
    )

    async def options(request):
        assert request.query == 'math reasoning and software agents'
        return [choice]

    async def stream(request):
        assert request.selection == choice
        yield 'complete', BenchmarkSearchResult()

    monkeypatch.setattr(papers, 'benchmark_options', options)
    monkeypatch.setattr(papers, 'stream_benchmark_search', stream)
    monkeypatch.setattr(papers.settings, 'clarification_service_key', SecretStr('internal-test'))
    client = TestClient(main.app)
    payload = {'query': 'math reasoning and software agents'}
    headers = {'X-Service-Key': 'internal-test'}

    assert client.post('/api/v1/papers/benchmark-options', json=payload).status_code == 401
    response = client.post('/api/v1/papers/benchmark-options', json=payload, headers=headers)
    assert response.status_code == 200
    selection, = response.json()
    assert selection['plan']['name'] == 'GSM8K'

    streamed = client.post('/api/v1/papers/benchmark-search/stream', json={**payload, 'selection': selection},
                           headers=headers)
    assert streamed.status_code == 200
    assert json.loads(streamed.text)['status'] == 'complete'


def test_rerank_protects_measured_papers_and_promotes_strong_verified_evidence():
    from app.papers.benchmark_rank import finish_rank

    rows = [{'id': str(i), 'external_id': str(i), 'title': f'Paper {i}', 'abstract': '',
             'citation_count': 10, 'year': 2022} for i in range(21)]
    rows[-1]['title'] = 'GSM8K mathematical reasoning'
    grades = {r['id']: 'result' for r in rows}
    grades['18'] = 'setup'
    proof = {'20': {'field': 'table', 'text': 'GSM8K test set accuracy 82.5%', 'metric_values': {'accuracy': '82.5%'}}}
    chosen = finish_rank(rows, [], proof, {}, 'GSM8K', 'mathematical reasoning', [], grades,
                         {'20': 'task_method'}, set())

    assert chosen[:10] == rows[:10]
    assert '18' not in {r['id'] for r in chosen}
    assert '20' in {r['id'] for r in chosen}


def test_exact_result_accepts_publisher_confirmed_split_with_directional_table_marker():
    from app.papers.benchmark_rank import exact_results

    rows = [{'id': 'math', 'year': date.today().year}, {'id': 'mmlu', 'year': date.today().year},
            {'id': 'variant', 'year': date.today().year}]
    proof = {'math': {'field': 'table', 'text': 'GSM8K, 1,319 items ↑ 91.4% 94.1%'},
             'mmlu': {'field': 'table', 'text': 'MMLU, 14,042 items ↑ 68.0% 70.0%'},
             'variant': {'field': 'table', 'text': 'GSM8K-Symbolic, 1,319 items ↑ 55.0% 57.0%'}}

    assert exact_results(rows, proof, {}, 'GSM8K', ['Use about 1K test problems.']) == [rows[0]]
    assert exact_results(rows, proof, {}, 'MMLU', ['Score the held-out set of 14,079 questions.']) == [rows[1]]


def test_screened_includes_ambiguous_papers_when_clef_is_unavailable(monkeypatch):
    from app.papers import benchmark_search as flow
    from app.papers.benchmark_models import BenchmarkPlan

    plan = BenchmarkPlan(name='GSM8K', seed_title='Benchmark source', task='Solve math word problems',
                         terms=['word problems'], metrics=['accuracy'])
    rows = [flow.row_from({'paperId': key, 'title': key, 'abstract': abstract}) for key, abstract in (
        ('clear', 'We evaluate our word problems method on the GSM8K test set and achieve 81.5% accuracy.'),
        ('ambiguous', 'GSM8K has math word problems. We present an overview.'),
        ('unrelated', 'This paper is about oceans.'),
    )]
    snapshots = []

    async def unavailable(client, batch, instruction, criteria):
        assert [row['id'] for row in batch] == ['ambiguous']
        assert snapshots
        return None

    monkeypatch.setattr(flow.models, 'decide', unavailable)
    asyncio.run(flow.verify(None, plan, rows, lambda screened, verified, *_: snapshots.append((screened, verified))))
    screened, verified = snapshots[-1]
    assert [r['id'] for r in screened] == ['clear', 'ambiguous']
    assert [r['id'] for r in verified] == ['clear']


def test_clef_receives_the_benchmark_result_near_the_end_of_an_abstract(monkeypatch):
    from app.papers import benchmark_search as flow
    from app.papers.benchmark_models import BenchmarkPlan

    plan = BenchmarkPlan(name='Cityscapes', seed_title='Benchmark source', task='Semantic segmentation',
                         terms=['semantic segmentation'], metrics=['mean intersection-over-union (mIoU)'])
    background = 'This sentence describes a different part of the architecture. ' * 20
    result = 'Our model achieves 84.0% mIoU on the original Cityscapes validation set.'
    abstract = 'We use Cityscapes for training. ADE20K achieves 50.3% mIoU. ' + background + result
    row = flow.row_from({'paperId': 'late-result', 'title': 'Example segmentation paper', 'abstract': abstract})
    monkeypatch.setattr(flow, '_paper_evidence', lambda *_: (None, None))
    sent = []

    async def decide(client, rows, instruction, criteria, *, secondary=None):
        excerpt = rows[0]['excerpt']
        sent.append(excerpt)
        assert result in excerpt
        assert 'ADE20K achieves 50.3%' not in excerpt
        label = 'result' if secondary else 'reports_results'
        return {row['id']: (label, None)}

    monkeypatch.setattr(flow.models, 'decide', decide)

    async def run():
        await flow.verify(None, plan, [row], lambda *_: None)
        await flow.review_rank(None, plan, [row], {}, {}, [])

    asyncio.run(run())
    assert len(sent) == 2
    assert len(sent[0]) <= 950
    assert len(sent[1].split('Abstract:\n', 1)[1]) <= 420


def test_gateway_reranker_receives_the_benchmark_result_near_the_end_of_an_abstract(monkeypatch):
    from app.papers import benchmark_models as models

    plan = models.BenchmarkPlan(name='Cityscapes', seed_title='Benchmark source', task='Semantic segmentation',
                                terms=['semantic segmentation'], metrics=['mean intersection-over-union (mIoU)'])
    background = 'We describe the design of the segmentation model. ' * 20
    result = 'Our model achieves 84.0% mIoU on the original Cityscapes validation set.'
    rows = [
        {'id': 'late', 'title': 'Late evaluation', 'citation_count': 42,
         'abstract': 'We use Cityscapes for training. ' + background + result},
        {'id': 'missing', 'title': 'No dataset in abstract', 'citation_count': None, 'abstract': background},
    ]
    sent = []

    async def capture(prompt, data, model, **kwargs):
        sent.append(model)
        assert result in data['1']['abstract']
        assert len(data['1']['abstract']) <= 600
        assert data['1']['evidence'] == 'Independent experimental excerpt'
        assert data['2']['abstract'] == background[:600]
        return {'ranked_ids': ['1', '2']}

    monkeypatch.setattr(models, '_json', capture)
    for model in models.MODELS:
        ranking = asyncio.run(models.rank_papers(plan, rows, {}, {'late': {'text': 'Independent experimental excerpt'}}, model))
        assert ranking == ['Late evaluation', 'No dataset in abstract']
    assert sent == list(models.MODELS)


def test_paper_nomination_allows_the_gateway_to_finish_long_responses(monkeypatch):
    from app.papers import benchmark_models as models

    plan = models.BenchmarkPlan(name='Cityscapes', seed_title='Benchmark source', task='Semantic segmentation',
                                terms=['semantic segmentation'], metrics=['mIoU'])

    async def complete(prompt, data, model, *, tokens, timeout, stage):
        assert timeout == 70
        assert tokens == 3900
        assert stage == 'nominate_papers'
        return {'papers': [{'title': 'A proposed paper'}]}

    monkeypatch.setattr(models, '_json', complete)
    proposals = asyncio.run(models.nominate(plan, {'title': plan.seed_title}, {}, models.MODELS[0]))
    assert [paper.title for paper in proposals] == ['A proposed paper']


def test_stalled_pdf_does_not_block_abstract_candidates_or_clef(monkeypatch):
    from app.papers import benchmark_search as flow
    from app.papers.benchmark_models import BenchmarkPlan

    plan = BenchmarkPlan(name='GSM8K', seed_title='Benchmark source', task='Solve math word problems',
                         terms=['word problems'], metrics=['accuracy'])
    rows = [flow.row_from({'paperId': key, 'title': key, 'abstract': abstract,
                           'openAccessPdf': {'url': 'https://example.org/test.pdf'}})
            for key, abstract in (
                ('clear', 'We evaluate our word problems method on the GSM8K test set and achieve 81.5% accuracy.'),
                ('ambiguous', 'GSM8K has math word problems. We present an overview.'),
            )]
    snapshots = []
    cancelled = []

    async def stalled_download(*args):
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.append(True)

    async def decide(client, batch, instruction, criteria):
        assert [row['id'] for row in batch] == ['ambiguous']
        assert snapshots[0] == (['clear', 'ambiguous'], ['clear'])
        return {'ambiguous': ('reports_results', None)}

    monkeypatch.setattr(flow, '_download', stalled_download)
    monkeypatch.setattr(flow, '_PDF_PREPARATION_SECONDS', .04, raising=False)
    monkeypatch.setattr(flow.models, 'decide', decide)
    asyncio.run(asyncio.wait_for(flow.verify(None, plan, rows, lambda screened, verified, *_:
        snapshots.append(([r['id'] for r in screened], [r['id'] for r in verified]))), .4))

    assert len(cancelled) == 2
    assert snapshots[-1] == (['clear', 'ambiguous'], ['clear', 'ambiguous'])


def test_pdf_deadline_covers_a_body_that_stops_yielding(monkeypatch):
    from app.papers import benchmark_text

    class SlowPDF(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'%PDF-'
            await asyncio.Event().wait()

    def respond(_):
        return httpx.Response(200, stream=SlowPDF())

    async def download():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            async with benchmark_text.document_read_budget(.04):
                return await benchmark_text.fetch_benchmark_resource(client, 'https://example.org/test.pdf', pdf=True)

    monkeypatch.setattr(benchmark_text, '_is_public_http_url', lambda _: True)

    with pytest.raises(TimeoutError):
        asyncio.run(asyncio.wait_for(download(), .4))


def test_arxiv_title_miss_skips_full_text_queue(monkeypatch):
    from app.papers import benchmark_search as flow
    from app.papers.benchmark_models import BenchmarkPlan

    plan = BenchmarkPlan(name='GSM8K', seed_title='Original', task='word problems', terms=['reasoning'], metrics=['accuracy'])
    row = flow.row_from({'paperId': 'no-copy', 'title': 'Paper with no arXiv copy', 'abstract': 'Saved abstract'})
    looked_up = []

    async def find_copy(client, title):
        looked_up.append(title)
        return None

    class DownloadQueue:
        async def __aenter__(self):
            raise AssertionError('A paper without an arXiv copy entered the download queue')

        async def __aexit__(self, *_):
            pass

    monkeypatch.setattr(flow.arxiv, 'find_copy', find_copy)
    monkeypatch.setattr(flow, '_read_openalex', lambda *_, **__: asyncio.sleep(0))
    assert asyncio.run(flow._read_full_text(row, plan, object(), DownloadQueue())) is None
    assert looked_up == [row['title']]
    assert row['abstract'] == 'Saved abstract'


def test_full_text_preserves_index_pdf_and_arxiv_fallbacks(monkeypatch):
    from app.papers import benchmark_search as flow, benchmark_text
    from app.papers.benchmark_models import BenchmarkPlan

    plan = BenchmarkPlan(name='Cityscapes', seed_title='Dataset paper', task='semantic segmentation',
                         terms=['semantic segmentation'], metrics=['mIoU'])
    pdf_text = 'First\nExperiments\nWe evaluate on the Cityscapes test set for semantic segmentation.'
    html = '''<html><article><h1>Method</h1><section><h2>1. Experiments</h2>
        <p>We evaluate semantic segmentation on the Cityscapes test set.</p>
        <figure><figcaption>Table 1: Cityscapes semantic segmentation results</figcaption>
        <table><tr><th>Model</th><th>mIoU</th></tr><tr><td>Ours</td><td>84.5</td></tr></table></figure>
        </section></article></html>'''
    atom = '''<feed xmlns="http://www.w3.org/2005/Atom">
        <entry><id>https://arxiv.org/abs/2501.00003v2</id><title>Exact semantic segmentation title</title>
        <summary>We evaluate semantic segmentation on the Cityscapes test set.</summary></entry>
        </feed>'''
    requests = []

    def respond(request):
        requests.append((request.url.host, request.url.path))
        if request.url.host == 'export.arxiv.org':
            assert 'Exact semantic segmentation title' in request.url.params['search_query']
            return httpx.Response(200, text=atom)
        if request.url.path == '/html/2501.00002':
            return httpx.Response(200, headers={'Content-Type': 'text/html'}, text=html)
        if request.url.path == '/html/2501.00003v2':
            return httpx.Response(404)
        if request.url.path in ('/first.pdf', '/pdf/2501.00003v2'):
            return httpx.Response(200, content=b'%PDF-test')
        return httpx.Response(404)

    monkeypatch.setattr(benchmark_text, '_is_public_http_url', lambda _: True)
    monkeypatch.setattr(flow, 'read_pdf_structure', lambda *_: (pdf_text, []))

    async def run():
        from app.papers import benchmark_arxiv

        async def no_wait(*_):
            return True

        monkeypatch.setattr(benchmark_arxiv, '_pace', no_wait)
        rows = [flow.row_from({'paperId': 'index', 'title': 'First', 'externalIds': {'ArXiv': '2501.00001'},
                               'openAccessPdf': {'url': 'https://publisher.example/first.pdf'}}),
                flow.row_from({'paperId': 'html', 'title': 'HTML', 'externalIds': {'ArXiv': '2501.00002'},
                               'openAccessPdf': {'url': 'https://arxiv.org/pdf/2501.00002'}}),
                flow.row_from({'paperId': 'pdf', 'title': 'Exact semantic segmentation title'})]
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            for row in rows:
                proof = await flow._collect_pdf_evidence([row], plan, client, 1)
                assert proof[row['id']][0]
                if row['id'] == 'html':
                    assert proof['html'][0]['metric_values'] == {'mIoU': '84.5'}
        assert [row['full_text_source'] for row in rows] == ['semantic_scholar_pdf', 'arxiv_html', 'arxiv_pdf']
        assert rows[-1]['abstract'].startswith('We evaluate')

    asyncio.run(run())
    assert ('publisher.example', '/first.pdf') in requests
    assert [request for request in requests if '2501.00001' not in request[1]
            and request[0] in {'arxiv.org', 'export.arxiv.org'}] == [
        ('arxiv.org', '/pdf/2501.00002'), ('arxiv.org', '/html/2501.00002'),
        ('export.arxiv.org', '/api/query'), ('arxiv.org', '/pdf/2501.00003v2'),
    ]


def test_benchmark_result_tags_abstract_and_unavailable_without_removing_paper():
    from app.papers import benchmark_search as flow
    from app.papers.benchmark_models import BenchmarkPlan

    plan = BenchmarkPlan(name='Cityscapes', seed_title='Dataset paper', task='semantic segmentation',
                         terms=['semantic segmentation'], metrics=['mIoU'])
    rows = [flow.row_from({'paperId': 'a', 'title': 'Method A', 'abstract': 'Abstract'}),
            flow.row_from({'paperId': 'b', 'title': 'Method B'})]
    result = flow._result([(plan, {'candidates': rows})], 20)
    assert [json.loads(p.metadata_json)['m3FullTextSource'] for p in result.candidates] == ['abstract_only', 'unavailable']


def test_arxiv_html_and_pdf_share_one_crawl_interval(monkeypatch):
    from app.papers import benchmark_arxiv

    waits = []

    async def advance(seconds):
        waits.append(seconds)

    monkeypatch.setattr(benchmark_arxiv, '_next_request', {})
    monkeypatch.setattr(benchmark_arxiv, 'monotonic', lambda: sum(waits))
    monkeypatch.setattr(benchmark_arxiv, 'asyncio', SimpleNamespace(sleep=advance))

    async def run():
        assert await benchmark_arxiv._pace('https://arxiv.org/html/2501.00001')
        assert await benchmark_arxiv._pace('https://arxiv.org/pdf/2501.00001')
        assert await benchmark_arxiv._pace('https://export.arxiv.org/api/query')
        assert await benchmark_arxiv._pace('https://export.arxiv.org/api/query')
        assert not await benchmark_arxiv._pace('https://export.arxiv.org/pdf/2501.00001')

    asyncio.run(run())
    assert waits == [15, 3]


@pytest.mark.parametrize(
    "retry_after,delay,redirect",
    [("120", 120, False), ("", 60, False), ("1", 15, False),
     ("Thu, 01 Jan 1970 00:18:40 GMT", 120, True)],
)
def test_arxiv_fulltext_429_excludes_fallback_until_retry_after(monkeypatch, retry_after, delay, redirect):
    from app.papers import benchmark_arxiv as arxiv, benchmark_text

    starts = []
    now = 100

    async def advance(seconds):
        nonlocal now
        now += seconds

    def respond(request):
        starts.append(now)
        if redirect and request.url.path == "/pdf/2501.00001":
            return httpx.Response(302, headers={"Location": "/pdf/2501.00001v1"})
        if request.url.path.startswith("/pdf/"):
            return httpx.Response(429, headers={"Retry-After": retry_after})
        return httpx.Response(200, content=b"<article>Test</article>")

    async def run():
        nonlocal now
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            assert await arxiv.download(client, "2501.00001", pdf=True) is None
            assert await arxiv._pace("https://export.arxiv.org/api/query")
            limited_at = 115 if redirect else 100
            assert now == limited_at
            assert await arxiv.download(client, "2501.00001", pdf=False) is None
            assert now == limited_at
            now += 1 if retry_after == "1" else delay
            assert await arxiv.download(client, "2501.00001", pdf=False)

    monkeypatch.setattr(arxiv, "_next_request", {})
    monkeypatch.setattr(arxiv, "_retry_until", {})
    monkeypatch.setattr(arxiv, "monotonic", lambda: now)
    monkeypatch.setattr(arxiv, "time", lambda: 1000)
    monkeypatch.setattr(arxiv, "asyncio", SimpleNamespace(sleep=advance))
    monkeypatch.setattr(benchmark_text, "_is_public_http_url", lambda _: True)
    asyncio.run(run())

    assert starts == ([100, 115, 115 + delay] if redirect else [100, 100 + delay])


def test_m3_uses_openalex_when_the_indexed_copy_is_missing(monkeypatch):
    from app.papers import benchmark_search as flow, benchmark_text
    from app.papers.benchmark_models import BenchmarkPlan

    title = 'Adaptive segmentation for urban scenes'
    doi = '10.1234/example'
    observed = []

    def respond(request):
        host = request.url.host
        observed.append(host)
        if host == 'api.openalex.org':
            return httpx.Response(200, json={
                'doi': f'https://doi.org/{doi}',
                'best_oa_location': {'is_oa': True, 'pdf_url': 'https://publisher.example/best.pdf',
                                     'source': {'type': 'journal'}},
                'locations': [{'is_oa': True, 'pdf_url': 'https://repository.example/open.pdf',
                               'source': {'type': 'repository'}}],
            })
        if host == 'repository.example':
            return httpx.Response(200, content=b'%PDF-data')
        return httpx.Response(404)

    plan = BenchmarkPlan(name='Cityscapes', seed_title='Dataset paper', task='semantic segmentation',
                         terms=['semantic segmentation'], metrics=['mIoU'])
    row = flow.row_from({'paperId': 'article', 'title': title,
                         'externalIds': {'DOI': doi, 'ArXiv': '2501.00003'},
                         'openAccessPdf': {'url': 'https://indexed.example/original.pdf'}})
    monkeypatch.setattr(benchmark_text, '_is_public_http_url', lambda _: True)
    monkeypatch.setattr(flow.settings, 'openalex_base_url', 'https://api.openalex.org')
    monkeypatch.setattr(flow.settings, 'fulltext_cache_path', None)
    monkeypatch.setattr(flow, 'read_pdf_structure', lambda *_: (title + '\n' + 'Evaluation on Cityscapes. ' * 45, []))

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await flow._read_full_text(row, plan, client, asyncio.Lock())

    doc = asyncio.run(run())
    assert observed.index('indexed.example') < observed.index('api.openalex.org') < observed.index('repository.example')
    assert 'arxiv.org' in observed
    assert doc[0] == 'https://repository.example/open.pdf'
    assert row['full_text_source'] == 'openalex_pdf'


def test_sota_resolves_an_openalex_title_without_queueing_arxiv(monkeypatch):
    from app.papers import benchmark_search as flow, benchmark_text
    from app.papers.benchmark_models import BenchmarkPlan

    title = 'Adaptive segmentation for urban scenes'
    observed = []

    def respond(request):
        observed.append(request.url.host)
        if request.url.host == 'api.openalex.org':
            assert request.url.params['search.title'] == title
            return httpx.Response(200, json={'results': [
                {'title': 'A different paper',
                 'best_oa_location': {'is_oa': True, 'pdf_url': 'https://wrong.example/paper.pdf'}},
                {'title': title, 'best_oa_location': {'is_oa': True, 'pdf_url': 'https://repository.example/paper.pdf'}},
            ]})
        assert request.url.host == 'repository.example'
        return httpx.Response(200, content=b'%PDF-fixture')

    async def unexpected_arxiv(*_args, **_kwargs):
        pytest.fail('SOTA queued arXiv even though it should resolve the paper through OpenAlex')

    monkeypatch.setattr(benchmark_text, '_is_public_http_url', lambda _: True)
    monkeypatch.setattr(flow.settings, 'openalex_base_url', 'https://api.openalex.org')
    monkeypatch.setattr(flow.settings, 'fulltext_cache_path', None)
    monkeypatch.setattr(flow.arxiv, 'find_copy', unexpected_arxiv)
    monkeypatch.setattr(flow.arxiv, 'download', unexpected_arxiv)
    monkeypatch.setattr(flow, 'read_pdf_structure', lambda *_: (
        title + '\nExperiments\nThe method obtains 83.5% mIoU on the Cityscapes test set.', [],
    ))
    row = flow.row_from({'paperId': 'new-paper', 'title': title})
    plan = BenchmarkPlan(name='Cityscapes', seed_title='Dataset paper', task='semantic segmentation',
                         terms=['segmentation'], metrics=['mIoU'])

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await flow._sota_sources(row, plan, client, asyncio.Lock())

    sources, timed_out = asyncio.run(run())
    assert not timed_out
    assert observed == ['api.openalex.org', 'repository.example']
    assert any(source.get('url') == 'https://repository.example/paper.pdf' for source in sources)


def test_sota_openalex_archive_keeps_key_off_redirects_and_source_links(monkeypatch):
    from app.papers import benchmark_search as flow, benchmark_text
    from app.papers.benchmark_models import BenchmarkPlan

    title = 'Adaptive segmentation for urban scenes'
    archive = 'https://content.openalex.org/works/W42.pdf'
    hosts = []

    def respond(request):
        host = request.url.host
        hosts.append(host)
        if host == 'arxiv.org':
            return httpx.Response(404)
        if host == 'api.openalex.org':
            assert 'content_urls' in request.url.params['select']
            assert request.headers['Authorization'] == 'Bearer example-key'
            return httpx.Response(200, json={
                'id': 'https://openalex.org/W42', 'title': title, 'doi': 'https://doi.org/10.48550/arxiv.2501.00001',
                'content_urls': {'pdf': archive},
                'best_oa_location': {'is_oa': True, 'pdf_url': 'https://arxiv.org/pdf/2501.00001'},
            })
        if host == 'content.openalex.org':
            assert request.headers['Authorization'] == 'Bearer example-key'
            return httpx.Response(302, headers={'location': 'https://storage.example/paper?signature=example'})
        assert host == 'storage.example'
        assert 'Authorization' not in request.headers
        return httpx.Response(200, content=b'%PDF-fixture')

    async def allow_request(_url):
        return True

    monkeypatch.setattr(flow.arxiv, '_pace', allow_request)
    monkeypatch.setattr(benchmark_text, '_is_public_http_url', lambda _: True)
    monkeypatch.setattr(flow.settings, 'openalex_api_key', SecretStr('example-key'))
    monkeypatch.setattr(flow.settings, 'openalex_base_url', 'https://api.openalex.org')
    monkeypatch.setattr(flow.settings, 'fulltext_cache_path', None)
    monkeypatch.setattr(flow, 'read_pdf_structure', lambda *_: (
        title + '\nExperiments\nThe method obtains 83.5% mIoU on the Cityscapes test set.', [],
    ))
    row = flow.row_from({'paperId': 'new-paper', 'title': title, 'externalIds': {'ArXiv': '2501.00001'}})
    plan = BenchmarkPlan(name='Cityscapes', seed_title='Dataset paper', task='semantic segmentation',
                         terms=['segmentation'], metrics=['mIoU'])

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await flow._sota_sources(row, plan, client, asyncio.Lock())

    sources, timed_out = asyncio.run(run())
    assert not timed_out
    assert hosts == ['arxiv.org', 'arxiv.org', 'api.openalex.org',
                     'content.openalex.org', 'storage.example']
    assert {source['url'] for source in sources if 'url' in source} == {archive}


def test_dns_validation_does_not_spend_pdf_read_budget(monkeypatch):
    from time import sleep
    from app.papers import benchmark_text

    def delayed_public_check(_url):
        sleep(.18)
        return True

    sent = []

    def respond(request):
        sent.append(request.url)
        return httpx.Response(200, content=b'%PDF-data')

    monkeypatch.setattr(benchmark_text, '_is_public_http_url', delayed_public_check)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            async with benchmark_text.document_read_budget(.12):
                return await benchmark_text.fetch_benchmark_resource(client, 'https://example.org/test.pdf', pdf=True)

    assert asyncio.run(run()) == ('https://example.org/test.pdf', b'%PDF-data')
    assert len(sent) == 1


@pytest.mark.parametrize('html_available', [True, False])
def test_sota_tries_free_arxiv_copy_before_openalex_archive(monkeypatch, html_available):
    from app.papers import benchmark_search as flow, benchmark_text
    from app.papers.benchmark_models import BenchmarkPlan

    title = 'Adaptive segmentation for urban scenes'
    archive = 'https://content.openalex.org/works/W42.pdf'
    identifier = '2501.00001'
    html_url = f'https://arxiv.org/html/{identifier}'
    pdf_url = f'https://arxiv.org/pdf/{identifier}'
    evidence = title + '\nExperiments\nThe method obtains 83.5% mIoU on the Cityscapes test set.'
    calls = []
    pdf_requests = 0

    def respond(request):
        nonlocal pdf_requests
        calls.append((request.url.host, request.url.path))
        if request.url.host == 'api.openalex.org':
            return httpx.Response(200, json={
                'id': 'https://openalex.org/W42', 'title': title, 'doi': f'https://doi.org/10.48550/arxiv.{identifier}',
                'content_urls': {'pdf': archive},
            })
        if request.url.host == 'content.openalex.org':
            return httpx.Response(429, headers={'Retry-After': '3600'})
        assert request.url.host == 'arxiv.org'
        assert 'Authorization' not in request.headers
        if request.url.path == f'/html/{identifier}':
            if html_available:
                return httpx.Response(200, content=f'<article>{evidence} {evidence}</article>'.encode())
            return httpx.Response(404)
        assert request.url.path == f'/pdf/{identifier}'
        pdf_requests += 1
        if html_available and pdf_requests == 1:
            return httpx.Response(404)
        return httpx.Response(200, content=b'%PDF-fixture')

    async def allow_request(_url):
        return True

    async def vision_read(_plan, _query, pages):
        assert len(pages) == 1 and pages[0]['url'] == pdf_url
        return []

    monkeypatch.setattr(benchmark_text, '_is_public_http_url', lambda _: True)
    monkeypatch.setattr(flow.settings, 'openalex_api_key', SecretStr('example-key'))
    monkeypatch.setattr(flow.settings, 'openalex_base_url', 'https://api.openalex.org')
    monkeypatch.setattr(flow.settings, 'fulltext_cache_path', None)
    monkeypatch.setattr(flow.open_copies, '_archive_retry_at', 0.0, raising=False)
    monkeypatch.setattr(flow.arxiv, '_pace', allow_request)
    monkeypatch.setattr(flow, 'read_pdf_structure', lambda *_: (evidence, []))
    monkeypatch.setattr(flow.vision, 'choose_pages', lambda *_: [{'page': 1, 'text': evidence, 'png': b'image'}])
    monkeypatch.setattr(flow, '_read_sota_images', vision_read)
    row = flow.row_from({'paperId': 'new-paper', 'title': title, 'externalIds': {'ArXiv': identifier}})
    plan = BenchmarkPlan(name='Cityscapes', seed_title='Dataset paper', task='semantic segmentation',
                         terms=['segmentation'], metrics=['mIoU'])

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            loaded = await flow._read_sota_sources(row, plan, client, asyncio.Lock(), True)
            assert not loaded[1]
            assert any(source.get('url') == (html_url if html_available else pdf_url) for source in loaded[0])
            state = {'sota': flow.sota.snapshot(plan, None)}
            if html_available:
                measured = [SimpleNamespace(paper_title=title, split='test')]
                assert await flow._image_evidence([row], [loaded], measured, plan, state, set(), client) == []
                assert pdf_requests == 1
            await flow._image_evidence([row], [loaded], [], plan, state, set(), client)
            assert state['sota_visual_pages'] == 1
            await flow._read_sota_sources(row, plan, client, asyncio.Lock(), False)

    asyncio.run(run())
    hosts = [host for host, _path in calls]
    assert calls[0] == ('arxiv.org', f'/pdf/{identifier}')
    assert 'content.openalex.org' not in hosts


def test_shared_index_redirect_preserves_known_arxiv_fallback(monkeypatch):
    from app.papers import benchmark_search as flow, benchmark_text
    from app.papers.benchmark_models import BenchmarkPlan

    doi = '10.1234/example'
    indexed = 'https://publisher.example/original.pdf'
    calls = []

    def respond(request):
        calls.append((request.url.host, request.url.path))
        if request.url.host == 'api.openalex.org':
            return httpx.Response(200, json={'doi': doi, 'best_oa_location': {'is_oa': True, 'pdf_url': indexed}})
        if str(request.url) == indexed:
            return httpx.Response(302, headers={'Location': 'https://arxiv.org/pdf/2501.00005'})
        if request.url.path == '/html/2501.00005':
            return httpx.Response(200, text='<article><h2>Experiments</h2><p>' + 'Cityscapes testing. ' * 20 + '</p></article>')
        if request.url.path == '/pdf/2501.00005':
            return httpx.Response(404)
        pytest.fail(f'Unexpected source URL: {request.url}')

    async def allow(*_):
        return True

    monkeypatch.setattr(flow.settings, 'openalex_base_url', 'https://api.openalex.org')
    monkeypatch.setattr(flow.settings, 'fulltext_cache_path', None)
    monkeypatch.setattr(benchmark_text, '_is_public_http_url', lambda _: True)
    monkeypatch.setattr(flow.open_copies, '_pace', allow)
    monkeypatch.setattr(flow.arxiv, '_pace', allow)
    row = flow.row_from({'paperId': 'article', 'title': 'Urban scenes', 'externalIds': {'DOI': doi},
                         'openAccessPdf': {'url': indexed}})
    plan = BenchmarkPlan(name='Cityscapes', seed_title='Dataset paper', task='segmentation',
                         terms=['semantic segmentation'], metrics=['mIoU'])

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await flow._read_full_text(row, plan, client, asyncio.Lock())

    assert asyncio.run(run())[0] == 'https://arxiv.org/html/2501.00005'
    assert row['full_text_source'] == 'arxiv_html'
    assert calls == [('publisher.example', '/original.pdf'), ('arxiv.org', '/pdf/2501.00005'),
                     ('arxiv.org', '/html/2501.00005'),
                     ('api.openalex.org', '/works/https://doi.org/10.1234/example')]


def test_public_url_timeout_prevents_http_send(monkeypatch):
    from time import sleep
    from app.papers import benchmark_text

    def stalled_dns(_):
        sleep(.19)
        return True

    async def run():
        def respond(_):
            pytest.fail('HTTP must wait for successful public-address validation')

        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            async with benchmark_text.document_read_budget(.12):
                return await benchmark_text.fetch_benchmark_resource(client, 'https://example.org/test.pdf')

    monkeypatch.setattr(benchmark_text, '_PUBLIC_URL_TIMEOUT_SECONDS', .06)
    monkeypatch.setattr(benchmark_text, '_is_public_http_url', stalled_dns)
    assert asyncio.run(run()) is None


def test_document_transport_can_pause_local_http_deadline_for_shared_broker(monkeypatch):
    from app.papers import benchmark_text

    class ShortHTTPBudget:
        def __getattr__(self, name):
            return getattr(asyncio, name)

        def timeout(self, seconds):
            return asyncio.timeout(.06 if seconds == 7 else seconds)

    async def delayed_broker(_):
        with benchmark_text.pause_document_budget():
            await asyncio.sleep(.14)
            return httpx.Response(200, content=b'%PDF-data')

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(delayed_broker)) as client:
            return await benchmark_text.fetch_benchmark_resource(client, 'https://example.org/test.pdf')

    monkeypatch.setattr(benchmark_text, 'asyncio', ShortHTTPBudget())
    monkeypatch.setattr(benchmark_text, '_is_public_http_url', lambda _: True)
    assert asyncio.run(run()) == ('https://example.org/test.pdf', b'%PDF-data')


def test_paced_fulltext_admission_keeps_direct_copies_and_marks_overflow(monkeypatch):
    from app.papers import benchmark_search as flow

    monkeypatch.setattr(flow.arxiv, 'fulltext_starts_before', lambda seconds: 1)
    arxiv = [flow.row_from({'paperId': key, 'title': key, 'externalIds': {'ArXiv': f'2501.0000{i}'},
                            'openAccessPdf': {'url': f'https://arxiv.org/pdf/2501.0000{i}'}})
             for i, key in enumerate(['first', 'overflow'], 1)]
    direct = flow.row_from({'paperId': 'direct', 'title': 'Direct copy',
                            'openAccessPdf': {'url': 'https://publisher.example/paper.pdf'}})
    admitted, deferred = flow._admit_fulltext([*arxiv, direct], 3, 15)
    assert [row['id'] for row in admitted] == ['first', 'direct']
    assert [row['id'] for row in deferred] == ['overflow']


def test_arxiv_pacing_does_not_wait_for_a_start_after_the_batch_reserve(monkeypatch):
    from app.papers import benchmark_search as flow

    monkeypatch.setattr(flow.arxiv, 'monotonic', lambda: 100)
    monkeypatch.setattr(flow.arxiv, '_next_request', {'fulltext': 112})
    assert flow.arxiv.fulltext_starts_before(15) == 0
    with flow.arxiv.fulltext_batch_budget(15):
        assert not asyncio.run(flow.arxiv._pace('https://arxiv.org/pdf/2501.00001'))
    assert flow.arxiv._next_request['fulltext'] == 112


def test_m3_successful_indexed_copy_does_not_wait_for_openalex(monkeypatch):
    from app.papers import benchmark_search as flow
    from app.papers.benchmark_models import BenchmarkPlan

    async def stalled_openalex(*_):
        pytest.fail('OpenAlex should not be contacted after a direct copy')

    async def indexed(*_):
        return ('https://publisher.example/paper.pdf', 'Text', []), 'pdf', 'https://publisher.example/paper.pdf'

    monkeypatch.setattr(flow.open_copies, '_openalex_urls', stalled_openalex)
    monkeypatch.setattr(flow, '_OPENALEX_READ_SECONDS', .04)
    monkeypatch.setattr(flow, '_download', indexed)
    monkeypatch.setattr(flow.settings, 'fulltext_cache_path', None)
    row = flow.row_from({'paperId': 'paper', 'title': 'Urban scenes',
                         'externalIds': {'DOI': '10.1234/example'},
                         'openAccessPdf': {'url': 'https://publisher.example/paper.pdf'}})
    plan = BenchmarkPlan(name='Cityscapes', seed_title='Dataset paper', task='segmentation',
                         terms=['semantic segmentation'], metrics=['mIoU'])

    async def run():
        async with flow.document_read_budget(.22):
            return await flow._read_full_text(row, plan, object(), asyncio.Lock())

    assert asyncio.run(run())[1] == 'Text'
    assert row['full_text_source'] == 'semantic_scholar_pdf'


def test_openalex_checks_content_identity_and_article_headings():
    from app.papers import benchmark_open_copies as copies

    row = {'title': 'Adaptive urban segmentation', 'doi': '10.1234/example'}
    assert not copies._matches_paper('A different paper cites 10.1234/example as prior art.', row)
    assert copies._matches_paper('A different title\nDOI: 10.1234/example\nContents', row)
    meta = '<meta name="citation_doi" content="10.1234/example">'
    nav = '<nav><h2>Methods</h2><h2>Results</h2></nav>'
    text = 'This is a paragraph with a detailed record of the experiments. ' * 35
    abstract = (meta + nav + '<article><h2>Abstract</h2><p>' + text + '</p></article>').encode()
    full_page = (meta + '<article><h2>Methods</h2><p>' + text + '</p><h2>Results</h2><p>' + text + '</p></article>').encode()
    assert copies.read_journal_html(abstract, row) == (None, None)
    assert copies.read_journal_html(full_page, row)[0]

def test_m3_uses_known_arxiv_id_without_querying_arxiv_metadata(monkeypatch):
    from app.papers import benchmark_search as flow, benchmark_text
    from app.papers.benchmark_models import BenchmarkPlan

    plan = BenchmarkPlan(name='Cityscapes', seed_title='Dataset paper', task='semantic segmentation',
                         terms=['semantic segmentation'], metrics=['mIoU'])
    row = flow.row_from({'paperId': 'candidate', 'title': 'Urban scenes',
                         'externalIds': {'ArXiv': '2501.00001v2', 'DOI': '10.1234/example'}})
    url = 'https://arxiv.org/pdf/2501.00001v2'
    requests = []

    def respond(request):
        requests.append(str(request.url))
        if str(request.url) == url:
            return httpx.Response(200, content=b'%PDF-test')
        return httpx.Response(404)

    async def allow(_):
        return True

    monkeypatch.setattr(benchmark_text, '_is_public_http_url', lambda _: True)
    monkeypatch.setattr(flow.settings, 'openalex_base_url', 'https://api.openalex.org')
    monkeypatch.setattr(flow.settings, 'fulltext_cache_path', None)
    monkeypatch.setattr(flow.arxiv, '_pace', allow)
    monkeypatch.setattr(flow, 'read_pdf_structure',
                        lambda *_: ('Experiments\nWe evaluate on the Cityscapes test set for semantic segmentation.', []))

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await flow._collect_pdf_evidence([row], plan, client, 1)

    proof = asyncio.run(run())
    assert url in requests
    assert not any('export.arxiv.org' in request for request in requests)
    assert proof[row['id']][0]
    assert row['full_text_source'] == 'arxiv_pdf'

def test_official_test_nomination_can_read_while_search_lanes_are_busy(monkeypatch):
    from app.papers import benchmark_search as flow

    plan = flow.models.BenchmarkPlan(name='DocVQA', seed_title='Benchmark introduction', arxiv='2007.00398',
                                     task='Document question answering', terms=['question answering'], metrics=['ANLS'])
    seed = flow.row_from({'paperId': 'seed', 'title': plan.seed_title})
    nominated = flow.row_from({'paperId': 'reference', 'title': 'An eligible nominated paper'})
    active_search_batches = 0
    search_batches_full = asyncio.Event()

    async def retrieve(*args):
        for lane in range(4):
            rows = [flow.row_from({'paperId': f'{lane}-{index}', 'title': f'Search paper {lane}-{index}'})
                    for index in range(8)]
            flow._RETRIEVAL_PROGRESS.get()(lane, rows)
        await asyncio.Event().wait()

    async def nominate(plan, seed, profile, model):
        if model != flow.models.MODELS[0]:
            await asyncio.Event().wait()
        await search_batches_full.wait()
        return [flow.models.BibliographyEntry(title=nominated['title'])]

    async def verify(client, plan, rows, progress, *, pdf_limit, **options):
        nonlocal active_search_batches
        if rows[0]['id'] == 'reference':
            assert pdf_limit > 0
            progress(rows, rows, {}, {})
            return
        active_search_batches += 1
        if active_search_batches == 2:
            search_batches_full.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(flow.settings, 'cloudflare_account_id', 'fixture')
    monkeypatch.setattr(flow.settings, 'cloudflare_api_token', SecretStr('fixture'))
    monkeypatch.setattr(flow, '_RUN_SECONDS', 3)
    monkeypatch.setattr(flow.catalog, 'discover', lambda _, plans: asyncio.sleep(0, plans))
    monkeypatch.setattr(flow.models, 'propose', lambda *_: asyncio.sleep(0, [plan]))
    monkeypatch.setattr(flow.models, 'nominate', nominate)
    monkeypatch.setattr(flow, 'seed_for', lambda *_: asyncio.sleep(0, seed))
    monkeypatch.setattr(flow, 'retrieve', retrieve)
    monkeypatch.setattr(flow, 'resolve', lambda *_: asyncio.sleep(0, ([nominated], {})))
    monkeypatch.setattr(flow, 'verify', verify)
    monkeypatch.setattr(flow, '_search_sota', lambda *_: pytest.fail('Baseline-only requests do not open a SOTA lane'))
    monkeypatch.setattr(flow, '_recover_sota', lambda *_: pytest.fail('Baseline-only requests do not retry SOTA'))

    result = asyncio.run(flow.benchmark_search(flow.BenchmarkSearchRequest(query='Evaluate on the official test split')))
    assert search_batches_full.is_set()
    assert result.verified == ['reference']
