import asyncio
from datetime import date
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pymupdf
import pytest

from app.papers import benchmark_search as flow, benchmark_vision
from app.papers.benchmark_models import BenchmarkPlan
from app.papers.benchmark_vision import choose_page, verified_and_provisional


def test_read_images_calls_luna_for_benchmark_evidence(monkeypatch):
    plan = BenchmarkPlan(name='CedarQA', seed_title='Dataset paper', task='Question answering',
                         terms=['question answering'], metrics=['accuracy'])
    invoke = AsyncMock(return_value=SimpleNamespace(content='{"observations":[]}'))
    factory = Mock(return_value=SimpleNamespace(ainvoke=invoke))
    monkeypatch.setattr(benchmark_vision.models, 'create_chat_model', factory)

    result = asyncio.run(benchmark_vision.read_images(plan, 'Read Table 7', [
        {'paper_id': 'cedar', 'paper_title': 'Cedar report', 'page': 2, 'png': b'fake png'},
    ]))

    assert result == []
    assert factory.call_args.kwargs['model'] == 'cx/gpt-6-luna'
    invoke.assert_awaited_once()


def test_visual_measurement_without_a_verified_split_does_not_get_ranked(monkeypatch):
    plan = BenchmarkPlan(name='CIFAR-10', seed_title='Original paper', task='Image classification',
                         terms=['classification'], metrics=['AutoAttack accuracy'])
    seed = flow.row_from({'paperId': 'origin', 'title': plan.seed_title, 'publicationDate': '2019-01-01'})
    paper = {'paperId': 'atlas', 'title': 'Atlas classification', 'publicationDate': '2026-08-01'}
    url = 'https://example.org/atlas.pdf'
    with pymupdf.open() as document:
        document.new_page().insert_text((50, 65), 'Introduction to image classification')
        page = document.new_page()
        page.insert_text((50, 65), 'Figure 1. CIFAR-10, Linf 8/255: Atlas AutoAttack accuracy 75.28%')
        pdf = document.tobytes()

    async def scholar(_client, route, *, params, body=None):
        return [] if route == '/paper/batch' else {'data': [paper]}

    async def read(_row, plan, _client, _lane, **_kwargs):
        return await flow._parse_pdf((url, pdf), plan)

    async def extract(*_args, **_kwargs):
        return {'results': []}

    async def observe(_plan, _query, pages):
        assert [(page['paper_id'], page['page']) for page in pages] == [('atlas', 2)]
        assert pages[0]['png'].startswith(b'\x89PNG')
        return [{'paper_id': 'atlas', 'dataset': 'CIFAR-10', 'model': 'Atlas', 'metric': 'AutoAttack robust accuracy',
                 'variant': 'Ours: AA=75.3%', 'protocol': 'Linf 8/255', 'score': 75.28, 'unit': '%', 'owned': True},
                {'paper_id': 'atlas', 'dataset': 'CIFAR-100', 'model': 'Atlas', 'metric': 'AutoAttack accuracy',
                 'protocol': 'Linf 8/255', 'score': 75.28, 'unit': '%', 'owned': True}]

    monkeypatch.setattr(flow, 'scholar', scholar)
    monkeypatch.setattr(flow, '_read_full_text', read)
    monkeypatch.setattr(flow.models, '_json', extract)
    monkeypatch.setattr(flow, '_read_sota_images', observe, raising=False)
    state = {}
    asyncio.run(flow._search_sota(None, None, plan, seed, None, state, today=date(2026, 11, 30)))

    snapshot = state['sota']
    assert snapshot.status == 'incomplete'
    assert snapshot.results == []
    found, = snapshot.visual_observations
    assert (found.model, found.score, found.page, found.source_url) == ('Atlas', '75.28', 2, url)


@pytest.mark.parametrize(('figure_in_setup', 'result_quote', 'expected_ranked'), [
    ('Figure 1', 'Figure 1: CIFAR-10 Atlas AutoAttack accuracy 75.28%.', True),
    ('Figure 2', 'Figure 1: CIFAR-10 Atlas AutoAttack accuracy 75.28%.', False),
    ('Figure 1', 'Figure 1: CIFAR-10 Atlas AutoAttack accuracy 77.13%.', False),
    ('Figure 1', 'Figure 1: CIFAR-100 Atlas AutoAttack accuracy 75.28%.', False),
    ('Figure 1', 'Figure 1: CIFAR-10-C test Atlas AutoAttack accuracy 75.28%.', False),
    ('Figure 1', 'Figure 1: CIFAR-10 validation Atlas AutoAttack accuracy 75.28%.', False),
    ('Figure 1', 'Figure 1: CIFAR-10 L2 0.5 Atlas AutoAttack accuracy 75.28%.', False),
    ('Figure 1', 'Figure 1: CIFAR-10 Linf 4/255 Atlas AutoAttack accuracy 75.28%.', False),
    ('Figure 1', 'Figure 1: CIFAR-10 L∞ 8/255 Atlas AutoAttack accuracy 75.28%.', True),
])
def test_visual_figure_joins_only_grounded_result_and_split_evidence(figure_in_setup, result_quote, expected_ranked):
    plan = BenchmarkPlan(name='CIFAR-10', seed_title='Original paper', task='Image classification',
                         terms=['classification'], metrics=['AutoAttack accuracy'])
    row = flow.row_from({'paperId': 'atlas', 'title': 'Atlas paper', 'publicationDate': '2026-08-01'})
    url = 'https://example.org/atlas.pdf'
    setup = f'For {figure_in_setup}, the CIFAR-10 test used Linf 8/255.'
    printed_result = result_quote if '75.28%' in result_quote else 'Figure 1: CIFAR-10 Atlas AutoAttack accuracy 75.28%.'
    text = printed_result + ' Background: CIFAR-10 is a standard dataset.'
    reading = {'paper_id': 'atlas', 'dataset': 'CIFAR-10', 'model': 'Atlas', 'metric': 'AutoAttack accuracy',
               'protocol': 'Linf 8/255', 'score': '75.28', 'unit': '%', 'owned': True, 'split': 'test',
               'figure': 'Figure 1', 'result_quote': result_quote, 'protocol_quote': setup}
    ranked, provisional = verified_and_provisional([reading], plan,
        [{'paper_id': 'atlas', 'url': url, 'page': 3, 'text': text}],
        {'atlas': row}, {'atlas': [{'url': url, 'text': setup}]}, set())

    assert bool(ranked) is expected_ranked
    assert bool(provisional) is not expected_ranked
    if ranked:
        assert ranked[0].page == 3 and ranked[0].protocol_quote == setup


def test_page_selection_prefers_primary_protocol_results_over_an_ablation():
    plan = BenchmarkPlan(name='GSM8K', seed_title='Original paper', task='Mathematical word problem reasoning',
                         terms=['mathematical reasoning', 'word problems'], metrics=['accuracy', 'pass@1'])
    with pymupdf.open() as document:
        page = document.new_page()
        page.insert_text((50, 65), 'Table 1: GSM8K accuracy in the corpus ablation. We achieve 70.1%.\n'
                                   '10.0\n20.0\n33.1\n40.0\n50.0\n66.6')
        page = document.new_page()
        page.insert_text((50, 65), 'Table 5: Main performance of our models on GSM8K.\n'
                                   'Chain-of-Thought Reasoning\nAtlas-RL 88.2%\n'
                                   'Tool-Integrated Reasoning\nAtlas-RL 86.7%\n'
                                   'These are Top1 scores for a single answer.')
        pdf = document.tobytes()

    selected = choose_page(pdf, plan)
    assert selected is not None and selected['page'] == 2


@pytest.mark.parametrize(('setup_table', 'split', 'row_dataset', 'expected'), [
    ('Table 3', 'test', 'Benchmark X', True),
    ('Table 2', 'test', 'Benchmark X', False),
    ('Table 3', 'validation', 'Benchmark X', False),
    ('Table 3', 'test', 'Benchmark Y', False),
])
def test_visual_table_links_cross_page_setup_with_matching_table_and_split(setup_table, split, row_dataset, expected):
    plan = BenchmarkPlan(name='Benchmark X', seed_title='Original paper', task='mathematical reasoning',
                         terms=['mathematical reasoning'], metrics=['pass@1'])
    row = flow.row_from({'paperId': 'atlas', 'title': 'Atlas report', 'publicationDate': '2026-08-01'})
    setup = f'For {setup_table}, Atlas evaluated with zero-shot pass@1 on the original Benchmark X {split} set.'
    quote = f'Atlas {row_dataset} pass@1 91.2%'
    with pymupdf.open() as document:
        document.new_page().insert_text((40, 45), setup)
        document.new_page().insert_text((40, 45), 'Table 3: Primary results on Benchmark X.\n' + quote)
        pdf = document.tobytes()
    page = choose_page(pdf, plan)
    assert page and page['page'] == 2
    page.update(paper_id='atlas', url='https://example.org/atlas.pdf')
    reading = {'paper_id': 'atlas', 'dataset': 'Benchmark X', 'model': 'Atlas', 'metric': 'pass@1',
               'protocol': 'zero-shot pass@1', 'score': '91.2', 'unit': '%', 'owned': True, 'split': 'test',
               'figure': 'Table 3', 'result_quote': quote, 'protocol_quote': setup}

    ranked, provisional = verified_and_provisional([reading], plan, [page], {'atlas': row}, {'atlas': []}, set())

    assert bool(ranked) is expected
    assert bool(provisional) is not expected
    if ranked:
        assert ranked[0].protocol_quote == setup and ranked[0].score == '91.2'


def test_visual_results_keep_optional_null_fields_and_literally_supported_top1():
    plan = BenchmarkPlan(name='GSM8K', seed_title='Original paper', task='Mathematical reasoning',
                         terms=['math'], metrics=['accuracy', 'pass@1'])
    row = flow.row_from({'paperId': 'atlas', 'title': 'Atlas paper', 'publicationDate': '2026-08-01'})
    page = {'paper_id': 'atlas', 'url': 'https://example.org/atlas.pdf', 'page': 12,
            'text': 'Table 5: GSM8K Atlas 88.2%. The others are Top1 scores.'}
    reading = {'paper_id': 'atlas', 'dataset': 'GSM8K', 'model': 'Atlas', 'metric': 'Top1 accuracy',
               'score': '88.2', 'unit': '%', 'owned': True, 'variant': None, 'split': None, 'protocol_quote': None}
    ranked, provisional = verified_and_provisional([reading], plan, [page], {'atlas': row}, {'atlas': []}, set())

    assert ranked == []
    item, = provisional
    assert (item.metric, item.score, item.page) == ('Top1', '88.2', 12)


def test_visual_accuracy_keeps_literal_top1_as_provisional():
    plan = BenchmarkPlan(name='Benchmark X', seed_title='Original paper', task='Mathematical reasoning',
                         terms=['mathematical reasoning'], metrics=['Exact-match answer accuracy'])
    row = flow.row_from({'paperId': 'atlas', 'title': 'Atlas paper', 'publicationDate': '2026-08-01'})
    page = {'paper_id': 'atlas', 'url': 'https://example.org/atlas.pdf', 'page': 12,
            'text': 'Table 5: Benchmark X Atlas 88.2%. The others are Top1 scores.'}
    reading = {'paper_id': 'atlas', 'dataset': 'Benchmark X', 'model': 'Atlas', 'metric': 'Exact-match answer accuracy',
               'score': '88.2', 'unit': '%', 'owned': True, 'split': None, 'protocol': 'Top1',
               'protocol_quote': 'The others are Top1 scores.'}
    ranked, provisional = verified_and_provisional([reading], plan, [page], {'atlas': row}, {'atlas': []}, set())
    assert ranked == []
    assert [(item.metric, item.score) for item in provisional] == [('Top1', '88.2')]

    reading['protocol_quote'] = 'Fabricated Top1 scores.'
    assert verified_and_provisional([reading], plan, [page], {'atlas': row}, {'atlas': []}, set()) == ([], [])


@pytest.mark.parametrize(('artifact_score', 'split', 'shots', 'expected'), [
    ('0.912345', 'test', 0, True),
    ('0.892', 'test', 0, False),
    ('0.912345', 'validation', 0, False),
    ('0.912345', 'test', 4, False),
])
def test_vision_requires_matching_author_measurement_and_requested_scope(artifact_score, split, shots, expected):
    plan = BenchmarkPlan(name='Benchmark X', seed_title='Original paper', task='Mathematical reasoning',
                         terms=['mathematical reasoning'], metrics=['accuracy'])
    row = flow.row_from({'paperId': 'atlas', 'title': 'Atlas report', 'publicationDate': '2026-08-01'})
    quote = 'Atlas-RL 7B 91.2%'
    page = {'paper_id': 'atlas', 'page': 2, 'url': 'https://example.org/atlas.pdf',
            'text': 'Table 3: Benchmark X results. Chain-of-Thought. ' + quote + ' The remaining rows are Top1 scores.',
            'author_results': [{
                'model': 'Atlas-RL', 'size': '7b', 'benchmark': 'Benchmark X', 'split': split, 'mode': 'cot',
                'accuracy': artifact_score, 'shots': shots, 'sampling': 'single-answer',
                'quote': 'Atlas-RL | benchmark-x-test | cot | accuracy | ' + artifact_score,
                'urls': ['https://raw.githubusercontent.com/owner/atlas/HEAD/evaluation/evaluation_results.json'],
            }]}
    reading = {'paper_id': 'atlas', 'dataset': 'Benchmark X', 'model': 'Atlas-RL 7B', 'metric': 'Top1 accuracy',
               'protocol': 'Chain-of-Thought, Top1', 'score': '91.2', 'unit': '%', 'owned': True, 'split': None,
               'figure': 'Table 3', 'result_quote': quote}
    ranked, provisional = verified_and_provisional([reading], plan, [page], {'atlas': row}, {'atlas': []}, set(),
                                                    query='Zero-shot, single-answer accuracy for 7B models')
    assert bool(ranked) is expected
    assert bool(provisional) is not expected
    if ranked:
        assert ranked[0].protocol_source_urls == page['author_results'][0]['urls']
        assert (ranked[0].split, ranked[0].score) == ('test', '91.2')
