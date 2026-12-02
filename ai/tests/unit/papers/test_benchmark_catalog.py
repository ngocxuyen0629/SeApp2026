import asyncio
from datetime import date

import httpx
import pytest

from app.papers import benchmark_catalog as catalog
from app.papers.benchmark_models import BenchmarkPlan


def _plan(**updates):
    return BenchmarkPlan(
        name='Cityscapes',
        seed_title='The Cityscapes Dataset for Semantic Urban Scene Understanding',
        task='Semantic segmentation of street scenes',
        terms=['semantic segmentation', 'street-scene segmentation'],
        metrics=['mIoU'],
    ).model_copy(update=updates)


def test_discovers_origin_grounded_benchmark_from_two_task_queries():
    calls = []

    def respond(request):
        assert request.url.host == 'paperswithcode.co'
        calls.append((request.url.path, dict(request.url.params)))
        if request.url.path.endswith('/tasks/'):
            if request.url.params['q'] == 'semantic segmentation':
                # Similar names can represent a different modality.
                return httpx.Response(200, json={'results': [{'id': '9', 'name': '3D semantic segmentation'}]})
            return httpx.Response(200, json={'results': [{'id': '1', 'name': 'Street-scene segmentation'}]})
        assert request.url.path.endswith('/datasets/')
        assert request.url.params['task'] == '1'
        return httpx.Response(200, json={'results': [
            {'id': '2', 'name': 'Foggy Cityscapes', 'parent_dataset_id': '1',
             'introducing_paper_title': 'Synthetic fog variants'},
            {'id': '3', 'name': 'UrbanScenes', 'description': 'A street-scene segmentation benchmark.',
             'introducing_paper_title': 'UrbanScenes: A Benchmark for Street-Scene Segmentation',
             'paper_url': 'https://paperswithcode.co/paper/2501.12345'},
        ]})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await catalog.discover(client, [_plan()])

    plans = asyncio.run(run())
    assert [plan.name for plan in plans] == ['Cityscapes', 'UrbanScenes']
    assert plans[1].arxiv == '2501.12345'
    assert plans[1].metrics == ['mIoU']
    assert sum(path.endswith('/tasks/') for path, _ in calls) == 2


def test_paper_ids_are_linked_to_exact_dataset_and_filter_by_paper_publication():
    calls = []

    def respond(request):
        calls.append(request.url.path)
        if request.url.path.endswith('/datasets/'):
            return httpx.Response(200, json={'results': [
                {'id': '10', 'name': 'Foggy Cityscapes'},
                {'id': '11', 'name': 'CityScapes', 'slug': 'cityscapes'},
            ]})
        assert request.url.params['dataset_id'] == '11'
        return httpx.Response(200, json={'results': [
            {'dataset_id': '10', 'paper_arxiv_id': '2512.00001', 'paper_published_date': '2025-12-01'},
            {'dataset_id': '11', 'paper_arxiv_id': '2512.00002v2', 'paper_published_date': '2025-12-01'},
            {'dataset_id': '11', 'paper_arxiv_id': '2512.00002', 'paper_published_date': '2025-12-01'},
            {'dataset_id': '11', 'paper_arxiv_id': '2401.00011', 'paper_published_date': '2024-01-01',
             'evaluated_on': '2025-12-01'},
            {'dataset_id': '11', 'paper_arxiv_id': '2512.00003', 'paper_published_date': 'bad date'},
            {'dataset_id': '11', 'paper_arxiv_id': 'invalid', 'paper_published_date': '2025-12-01'},
        ]})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await catalog.paper_ids(client, _plan(), date(2025, 1, 1))

    assert asyncio.run(run()) == ['ARXIV:2512.00002']
    assert len(calls) == 2


def test_ranked_catalog_leads_include_distinct_papers_without_requiring_same_model_size():
    def respond(request):
        if request.url.path.endswith('/datasets/'):
            return httpx.Response(200, json={'results': [{'id': '29', 'name': 'DocVQA'}]})
        assert request.url.params['dataset_id'] == '29'
        assert request.url.params['ordering'] == 'best_rank'
        assert int(request.url.params['page_size']) > 24
        return httpx.Response(200, json={'results': [
            {'dataset_id': '29', 'paper_arxiv_id': '2401.00001', 'paper_published_date': '2024-01-01'},
            {'dataset_id': '29', 'paper_arxiv_id': '2502.00002', 'paper_published_date': '2025-02-01'},
            {'dataset_id': '29', 'paper_arxiv_id': '2502.00002v2', 'paper_published_date': '2025-02-01'},
            {'dataset_id': '29', 'paper_arxiv_id': '2504.00003', 'paper_published_date': '2025-04-01',
             'model_name': 'Reported variant 72B'},
        ]})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await catalog.paper_ids(client, _plan(name='DocVQA'), date(2025, 1, 1), ranked=True)

    assert asyncio.run(run()) == ['ARXIV:2502.00002', 'ARXIV:2504.00003']


def test_catalog_failure_leaves_existing_proposal_and_yields_no_papers(monkeypatch):
    monkeypatch.setattr(catalog, '_retry_at', 0.0)
    calls = []

    def respond(request):
        calls.append(request.url.path)
        return httpx.Response(429, headers={'retry-after': '30'})

    plan = _plan()

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await catalog.discover(client, [plan]), await catalog.paper_ids(client, plan, None)

    assert asyncio.run(run()) == ([plan], [])
    assert len(calls) == 1

def test_proposal_failure_is_distinct_from_an_explicit_empty_list(monkeypatch):
    from app.papers import benchmark_models as models

    async def exercise():
        for data, expected in (
            ({'benchmarks': []}, []),
            ({'benchmarks': [{}]}, 'invalid_payload'),
            ({}, 'invalid_payload'),
        ):
            async def reply(*args, **kwargs):
                return data

            monkeypatch.setattr(models, '_json', reply)
            result = await models.propose({})
            assert (result.value if isinstance(result, models.ProposalFailure) else result) == expected

    asyncio.run(exercise())


def test_failed_proposal_searches_profile_but_valid_abstention_does_not(monkeypatch):
    from app.papers import benchmark_models as models

    queries = []

    def respond(request):
        queries.append((request.url.path, request.url.params['q']))
        return httpx.Response(200, json={'results': [{
            'name': 'HotpotQA', 'introducing_paper_title': 'HotpotQA: A Dataset',
            'description': 'Multi-hop reading comprehension with supporting sentences.',
            'paper_url': 'https://arxiv.org/abs/1809.09600',
        }]})

    async def choose(*args, **kwargs):
        assert 'supporting sentences' in str(args[1])
        return {'index': 0, 'task': 'Multi-hop reading comprehension',
                'terms': ['multi-hop question answering'], 'metrics': ['F1']}

    monkeypatch.setattr(models, '_json', choose)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            private = {'query': 'Private greenhouse footage', 'fields': {'constraints': ['Require SP4']}}
            assert await catalog.expand_proposals(client, [], private) == []
            assert not queries
            profile = {'query': 'Multi-hop reading comprehension', 'fields': {'constraints': ['Require supporting sentences']}}
            return await catalog.expand_proposals(client, models.ProposalFailure.TIMEOUT, profile)

    assert [plan.name for plan in asyncio.run(run())] == ['HotpotQA']
    assert queries == [('/api/v1/datasets/', 'Multi-hop reading comprehension')]

def test_catalog_augmentation_requires_support_for_original_scope(monkeypatch):
    async def suggest(client, plans):
        return [*plans, _plan(name='Unrelated alternative')]

    async def reject(*args, **kwargs):
        return {'index': None}

    monkeypatch.setattr(catalog, 'discover', suggest)
    monkeypatch.setattr(catalog.models, '_json', reject)
    requested = _plan()
    profile = {'query': 'Street scenes', 'fields': {'constraints': ['Use original validation split']}}
    assert asyncio.run(catalog.expand_proposals(object(), [requested], profile)) == [requested]

def test_catalog_fallback_can_ground_an_alternate_proposal_by_exact_name(monkeypatch):
    from app.papers import benchmark_models as models

    queries = []

    def respond(request):
        query = request.url.params['q']
        queries.append(query)
        rows = [{
            'name': 'HotpotQA', 'introducing_paper_title': 'Published original paper',
            'paper_url': 'https://arxiv.org/abs/1809.09600',
        }] if query == 'HotpotQA' else []
        return httpx.Response(200, json={'results': rows})

    async def alternate(profile, model, *, timeout):
        assert model == models.MODELS[1]
        assert timeout <= 12
        return [_plan(name='HotpotQA', seed_title='Unverified model title')]

    monkeypatch.setattr(models, 'propose', alternate)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await catalog.expand_proposals(client, models.ProposalFailure.TIMEOUT,
                                                  {'query': 'Multi-hop questions with sentence evidence'})

    results = asyncio.run(run())
    assert queries == ['Multi-hop questions with sentence evidence', 'HotpotQA']
    assert [(plan.name, plan.seed_title) for plan in results] == [('HotpotQA', 'Published original paper')]

def test_catalog_lookup_does_not_equate_humaneval_plus_with_original():
    def respond(request):
        assert request.url.path.endswith('/datasets/')
        return httpx.Response(200, json={'results': [{'id': '9', 'name': 'HumanEval+'}]})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await catalog.paper_ids(client, _plan(name='HumanEval'), None)

    assert asyncio.run(run()) == []


def test_explicit_benchmark_can_recover_from_catalog_publication_and_metric_without_a_model(monkeypatch):
    from app.papers.benchmark_models import ProposalFailure

    def respond(request):
        assert request.url.path.endswith('/datasets/')
        rows = [{'name': 'DocVQA', 'introducing_paper_title': 'DocVQA: A Dataset for VQA on Document Images',
                 'paper_url': 'https://arxiv.org/abs/2007.00398'}] if request.url.params['q'] == 'DocVQA' else []
        return httpx.Response(200, json={'results': rows})

    monkeypatch.setattr(catalog.models, 'propose', lambda *_args, **_kwargs: pytest.fail('Unexpected retry'))

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await catalog.expand_proposals(client, ProposalFailure.TIMEOUT, {
                'query': 'Compare results on the DocVQA official test split.',
                'fields': {'benchmark': 'DocVQA', 'topic': 'Document question answering', 'outcome_measure': 'ANLS'},
            })

    [plan] = asyncio.run(run())
    assert (plan.name, plan.arxiv, plan.metrics) == ('DocVQA', '2007.00398', ['ANLS'])


def test_blind_fallback_uses_catalog_task_candidates_with_independent_scope_confirmation(monkeypatch):
    from app.papers.benchmark_models import ProposalFailure

    def respond(request):
        params = request.url.params
        if request.url.path.endswith('/tasks/'):
            assert params['q'] == 'document'
            rows = [{'id': '308', 'name': 'Document Understanding'}]
        elif params.get('task') == '308':
            rows = [{'id': '29', 'name': 'DocVQA', 'introducing_paper_title': 'DocVQA Original Source',
                     'paper_url': 'https://arxiv.org/abs/2007.00398',
                     'description': 'Single scanned document images with a public test split.'}]
        else:
            rows = []
        return httpx.Response(200, json={'results': rows})

    async def propose(*args, **kwargs):
        return ProposalFailure.TIMEOUT

    async def choose(_client, rows, _instruction, _criteria, *, profile):
        assert [r['title'] for r in rows] == ['DocVQA']
        assert 'Single scanned document' in rows[0]['abstract']
        return {rows[0]['id']: ('matches', None)}

    monkeypatch.setattr(catalog.models, 'propose', propose)
    monkeypatch.setattr(catalog.models, 'decide', choose)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await catalog.expand_proposals(client, ProposalFailure.TIMEOUT, {
                'query': 'Find a public benchmark and results from its official test split.',
                'fields': {'topic': 'English single-document image question answering',
                           'outcome_measure': 'Average normalized Levenshtein similarity'},
            })

    [plan] = asyncio.run(run())
    assert (plan.name, plan.metrics) == ('DocVQA', ['ANLS'])


def test_free_text_catalog_match_respects_explicitly_excluded_benchmark(monkeypatch):
    from app.papers.benchmark_models import ProposalFailure

    def respond(request):
        candidate = {'id': '29', 'name': 'DocVQA', 'introducing_paper_title': 'DocVQA Original Source',
                     'paper_url': 'https://arxiv.org/abs/2007.00398', 'description': 'A public test split.'}
        return httpx.Response(200, json={'results': [candidate] if request.url.params.get('q') == 'DocVQA' else []})

    async def propose(*args, **kwargs):
        return ProposalFailure.TIMEOUT

    async def reject(_client, rows, _instruction, _criteria, *, profile):
        assert 'Exclude DocVQA' in profile['query']
        return {row['id']: ('other', None) for row in rows}

    monkeypatch.setattr(catalog.models, 'propose', propose)
    monkeypatch.setattr(catalog.models, 'decide', reject)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await catalog.expand_proposals(client, ProposalFailure.TIMEOUT, {
                'query': 'Exclude DocVQA. Compare models using our unreleased private document images.',
            })

    assert asyncio.run(run()) == []

def test_catalog_search_covers_distinct_tasks_before_repeating_task_variants():
    queries = []

    def respond(request):
        queries.append(request.url.params['q'])
        return httpx.Response(200, json={'results': []})

    plans = [_plan(), _plan(name='CedarQA', task='Question answering', terms=['question answering'])]

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await catalog.discover(client, plans)

    assert asyncio.run(run()) == plans
    assert queries == ['semantic segmentation', 'question answering']


def test_datacite_finds_unscaled_metric_without_treating_episode_count_as_a_score():
    def respond(request):
        results = []
        for identifier, abstract in (
            ('2504.00001', 'Our D4RL normalized score is 74.1 without extra training.'),
            ('2504.00002', 'We use 1000 episodes on D4RL and report normalized score.'),
        ):
            results.append({'attributes': {
                'doi': f'10.48550/arXiv.{identifier}', 'titles': [{'title': identifier}],
                'descriptions': [{'descriptionType': 'Abstract', 'description': abstract}],
                'dates': [{'dateType': 'Submitted', 'date': '2025-04-21'}],
            }})
        return httpx.Response(200, json={'data': results})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await catalog.arxiv_abstract_leads(
                client, _plan(name='D4RL', metrics=['normalized score']), date(2025, 1, 1))

    assert [identifier for identifier, *_ in asyncio.run(run())] == ['2504.00001']
