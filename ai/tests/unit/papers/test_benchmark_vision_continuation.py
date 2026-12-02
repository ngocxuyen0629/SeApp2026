import asyncio

import pymupdf
import pytest

from app.papers import benchmark_search as flow
from app.papers import benchmark_vision as vision
from app.papers.benchmark_models import BenchmarkPlan


def _plan():
    return BenchmarkPlan(name='CedarQA', seed_title='Dataset paper', task='Question answering',
                         terms=['question answering'], metrics=['accuracy'])


def _draw_row(page, y, name, validation, test, *, shift=0):
    for x, value in zip((50, 290 + shift, 425 + shift), (name, validation, test), strict=True):
        page.insert_text((x, y), value)


def _fixture(second_caption, *, shift=0):
    with pymupdf.open() as document:
        first = document.new_page()
        first.insert_text((50, 125), 'Table 7. CedarQA accuracy results')
        _draw_row(first, 180, 'Model', 'Validation accuracy (%)', 'Test accuracy (%)')
        _draw_row(first, 702, 'Baseline 20', '63.10', '57.40')
        _draw_row(first, 724, 'Baseline 21', '63.23', '57.57')
        second = document.new_page()
        if second_caption:
            second.insert_text((50, 122), second_caption)
        _draw_row(second, 174, 'Baseline 22', '64.10', '58.40', shift=shift)
        _draw_row(second, 196, 'Proposed CedarNet', '93.17', '81.42', shift=shift)
        third = document.new_page()
        third.insert_text((50, 122), 'Table 9. Ablation results')
        _draw_row(third, 174, 'Proposed CedarNet', '87.16', '70.31')
        _draw_row(third, 196, 'Baseline', '64.21', '58.46')
        return document.tobytes()


@pytest.mark.parametrize(('caption', 'expected'), [
    ('Table 7 (continued)', [1, 2]),
    ('', [1, 2]),
    ('Table 8. Different measurements', [1]),
])
def test_choose_pages_stops_at_the_next_table(caption, expected):
    pdf = _fixture(caption)
    plan = _plan()

    assert vision.choose_page(pdf, plan)['page'] == 1
    images = vision.choose_pages(pdf, plan)

    assert [image['page'] for image in images] == expected
    assert all(image['png'].startswith(b'\x89PNG') for image in images)


def test_unmarked_page_needs_aligned_score_columns():
    images = vision.choose_pages(_fixture('', shift=20), _plan())

    assert [image['page'] for image in images] == [1]


def test_continued_result_uses_the_page_that_actually_contains_the_row():
    plan = _plan()
    row = flow.row_from({'paperId': 'cedar', 'title': 'CedarNet report'})
    pages = [
        {**image, 'paper_id': 'cedar', 'url': 'https://example.org/report.pdf'}
        for image in vision.choose_pages(_fixture(''), plan)
    ]
    reading = {'paper_id': 'cedar', 'dataset': 'CedarQA', 'model': 'CedarNet', 'metric': 'accuracy',
               'result_quote': 'Proposed CedarNet 93.17 81.42', 'figure': 'Table 7',
               'score': '81.42', 'unit': '%', 'owned': True}

    ranked, provisional = vision.verified_and_provisional([reading], plan, pages,
                                                           {'cedar': row}, {'cedar': []}, set())

    assert ranked == []
    result, = provisional
    assert (result.page, result.score) == (2, '81.42')


@pytest.mark.parametrize(('split', 'score', 'verified_expected'), [
    ('test', '81.42', True),
    ('test', '93.17', False),
])
def test_confirmed_continuation_requires_score_under_the_requested_split(split, score, verified_expected):
    plan = _plan()
    row = flow.row_from({'paperId': 'cedar', 'title': 'CedarNet report'})
    url = 'https://example.org/report.pdf'
    pages = [{**page, 'paper_id': 'cedar', 'url': url}
             for page in vision.choose_pages(_fixture(''), plan)]
    reading = {'paper_id': 'cedar', 'dataset': 'CedarQA', 'model': 'CedarNet', 'metric': 'accuracy',
               'result_quote': 'Proposed CedarNet 93.17 81.42', 'figure': 'Table 7',
               'split': split, 'protocol': 'test accuracy',
               'protocol_quote': 'Table 7. CedarQA accuracy results Model Validation accuracy (%) Test accuracy (%)',
               'score': score, 'unit': '%', 'owned': True}

    ranked, _ = vision.verified_and_provisional([reading], plan, pages, {'cedar': row}, {'cedar': []}, set())

    assert bool(ranked) is verified_expected
    if ranked:
        assert ranked[0].page == 2
        assert ranked[0].protocol_source_urls == [url + '#page=1']

def test_choose_pages_prefers_matching_table_over_figure_and_subset():
    with pymupdf.open() as document:
        figure = document.new_page()
        figure.insert_text((50, 80), 'Figure 2. CedarQA accuracy results. Accuracy 54.8%. Accuracy 55.9%.')
        subset = document.new_page()
        subset.insert_text((50, 80), 'Table 2. Performance on the regression subset of CedarQA.')
        subset.insert_text((50, 100), 'Accuracy 54.8%. Accuracy 55.9%. Accuracy 56.2%.')
        overall = document.new_page()
        overall.insert_text((50, 80), 'Table 7. Overall performance on CedarQA.')
        _draw_row(overall, 180, 'Model', 'Validation accuracy (%)', 'Test accuracy (%)')
        _draw_row(overall, 724, 'CedarNet', '93.17', '81.42')
        continued = document.new_page()
        continued.insert_text((50, 80), 'Table 7 continued from previous page')
        _draw_row(continued, 130, 'CedarNet XL', '94.74', '82.54')
        pdf = document.tobytes()

    images = vision.choose_pages(pdf, _plan())
    assert [image['page'] for image in images] == [3, 4]

    subset_plan = _plan().model_copy(update={'task': 'regression subset question answering'})
    assert vision.choose_page(pdf, subset_plan)['page'] == 2

def test_extract_table_rows_preserves_groups_metric_and_physical_pages():
    plan = _plan().model_copy(update={'task': 'Compare Focused and Cluttered image subsets', 'metrics': ['EM']})
    with pymupdf.open() as document:
        generic = document.new_page()
        generic.insert_text((50, 80), 'Table 1. Overall CedarQA performance. EM 80.0%.')
        first = document.new_page()
        first.insert_text((50, 75), 'Table 1 (continued)')
        first.insert_text((50, 125), 'Table 7. CedarQA performance for "Focused" and "Cluttered" image subsets.')
        for x, label in ((50, 'Model'), (240, 'Subset'), (288, 'EM (%)'), (410, 'RA (%)')):
            first.insert_text((x, 180), label)
        first.insert_text((50, 712), 'CedarNet (D)')
        first.insert_text((240, 712), 'Focused')
        first.insert_text((288, 712), '31.91 ± 3.51')
        first.insert_text((410, 712), '36.98 ± 3.76')
        second = document.new_page()
        second.insert_text((50, 122), 'Table 7 (continued)')
        for x, label in ((50, 'Model'), (240, 'Subset'), (288, 'EM (%)'), (410, 'RA (%)')):
            second.insert_text((x, 158), label)
        second.insert_text((240, 176), 'Cluttered')
        second.insert_text((288, 176), '33.14 ± 3.16')
        second.insert_text((410, 176), '36.66 ± 3.33')
        pdf = document.tobytes()

    pages = vision.choose_pages(pdf, plan)
    assert [page['page'] for page in pages] == [2, 3]
    rows = vision.extract_table_rows(plan, pages)
    assert [(row['model'], row['mode'], row['score'], row['raw_score'], row['page'], row['protocol_page'])
            for row in rows] == [
        ('CedarNet (D)', 'Focused', '31.91', '31.91 ± 3.51', 2, 2),
        ('CedarNet (D)', 'Cluttered', '33.14', '33.14 ± 3.16', 3, 2),
    ]
    assert rows[1]['quote'].startswith('Cluttered 33.14')

def test_grounded_grouped_row_is_provisional_with_physical_source_page():
    plan = _plan().model_copy(update={'task': 'Compare Focused and Cluttered image subsets', 'metrics': ['EM']})
    with pymupdf.open() as document:
        first = document.new_page()
        first.insert_text((50, 125), 'Table 7. CedarQA performance for "Focused" and "Cluttered".')
        second = document.new_page()
        second.insert_text((50, 122), 'Table 7 (continued)')
        first = document[0]
        for page in (first, second):
            for x, label in ((50, 'Model'), (240, 'Subset'), (288, 'EM (%)')):
                page.insert_text((x, 180), label)
        first.insert_text((50, 712), 'CedarNet (D)')
        first.insert_text((240, 712), 'Focused')
        first.insert_text((288, 712), '31.91')
        second.insert_text((240, 198), 'Cluttered')
        second.insert_text((288, 198), '33.14')
        pdf = document.tobytes()

    url = 'https://example.org/report.pdf'
    pages = [{**page, 'url': url, 'paper_id': 'cedar'} for page in vision.choose_pages(pdf, plan)]
    row = flow.row_from({'paperId': 'cedar', 'title': 'Cedar report'})
    reading = dict(paper_id='cedar', dataset='CedarQA', model='CedarNet', variant='D',
                   metric='EM', figure='Table 7', score='33.14', unit='%', owned=True)
    ranked, provisional = vision.verified_and_provisional(
        [reading], plan, pages, {'cedar': row}, {'cedar': []}, set(),
    )

    assert ranked == []
    result, = provisional
    assert (result.model, result.score, result.page, result.protocol, result.source_url) == (
        'CedarNet (D)', '33.14', 2, 'Cluttered', url,
    )
    reading['protocol'] = 'Focused'
    assert vision.verified_and_provisional([reading], plan, pages, {'cedar': row}, {'cedar': []}, set()) == ([], [])

@pytest.mark.parametrize(('seconds_left', 'expected_calls'), [(30, [1, 2]), (2, [1])])
def test_empty_image_read_retries_alternate_with_remaining_budget(monkeypatch, seconds_left, expected_calls):
    plan = _plan()
    url = 'https://example.org/report.pdf'
    row = flow.row_from({'paperId': 'cedar', 'title': 'Cedar report'})
    with pymupdf.open() as document:
        document.new_page().insert_text((50, 90), 'Table 1. CedarQA accuracy results. 81.2%.')
        document.new_page().insert_text((50, 90), 'Figure 3. CedarQA accuracy results. 88.5%.')
        pdf = document.tobytes()
    state = {'sota': flow.sota.snapshot(plan, row)}
    calls = []

    async def read_images(_plan, _query, pages):
        selected, = pages
        calls.append(selected['page'])
        if selected['page'] == 1:
            return []
        return [dict(paper_id='cedar', dataset='CedarQA', model='CedarQA', metric='accuracy',
                     score='88.5', unit='%', owned=True)]

    async def author_evidence(*_args):
        return {}

    monkeypatch.setattr(flow, '_read_sota_images', read_images)
    monkeypatch.setattr(flow, 'read_author_evidence', author_evidence)

    async def measure():
        end = asyncio.get_running_loop().time() + seconds_left
        return await flow._image_evidence([row], [([], False, (url, pdf))], [], plan, state, set(), None,
                                          deadline=end)

    assert asyncio.run(measure()) == []
    assert calls == expected_calls

def test_domain_group_continues_without_copying_its_label_into_the_result_quote():
    plan = _plan().model_copy(update={'name': 'Economic Networks', 'metrics': ['NDCG']})
    with pymupdf.open() as document:
        first = document.new_page()
        first.insert_text((50, 80), 'Table 3. Results grouped by domain.')
        for x, label in ((50, 'Domain'), (200, 'Algorithm'), (420, 'NDCG')):
            first.insert_text((x, 140), label)
        first.insert_text((50, 300), 'Economic\nNetworks')
        first.insert_text((200, 300), 'GAE\nNeoGNN')
        first.insert_text((420, 300), '0.8800\n0.8940')
        second = document.new_page()
        second.insert_text((50, 80), 'Table 3. (continued)')
        for x, label in ((50, 'Domain'), (200, 'Algorithm'), (420, 'NDCG')):
            second.insert_text((x, 140), label)
        second.insert_text((200, 160), 'PULL')
        second.insert_text((420, 160), '0.9060')
        second.insert_text((200, 175), 'RA')
        second.insert_text((420, 175), '0.7000')
        second.insert_text((50, 237), 'Other Networks')
        second.insert_text((200, 222), 'OtherGNN\nAnotherGNN')
        second.insert_text((420, 222), '0.9020\n0.9060')
        pdf = document.tobytes()

    pages = vision.choose_pages(pdf, plan)
    assert [page['page'] for page in pages] == [1, 2]
    cells = vision.extract_table_rows(plan, pages)
    expected = {'NeoGNN': ('0.8940', 1), 'PULL': ('0.9060', 2)}
    for model, (score, page) in expected.items():
        result, = [cell for cell in cells if cell['model'] == model]
        assert (result['score'], result['page'], result['protocol_page'], result['group_page']) == (score, page, 1, 1)
        assert result['mode'] == 'Economic Networks'
    assert not {'OtherGNN', 'AnotherGNN'} & {cell['model'] for cell in cells}
    reading = dict(paper_id='paper', dataset=plan.name, model='PULL', metric='NDCG', figure='Table 3',
                   protocol='Economic Networks', score='0.9060', unit='number',
                   result_quote='Economic Networks | PULL | 0.9060', owned=True)
    result = vision.ground_table_reading(plan, pages, reading, cells=cells)
    assert result['quote'] == 'PULL 0.9060'
    assert vision.ground_table_reading(plan, pages, dict(reading, model='OtherGNN'), cells=cells) is None
    assert vision.ground_table_reading(plan, pages, dict(reading, protocol='Other Networks'), cells=cells) is None

    url = 'https://example.org/domain.pdf'
    selected = [{**page, 'url': url, 'paper_id': 'paper'} for page in pages]
    row = flow.row_from({'paperId': 'paper', 'title': 'Domain benchmark results'})
    ranked, provisional = vision.verified_and_provisional(
        [reading], plan, selected, {'paper': row}, {'paper': []}, set(),
        query='Compare NeoGNN and PULL on Economic Networks.',
    )
    assert ranked == []
    assert {(item.model, item.page, item.score) for item in provisional} == {
        ('NeoGNN', 1, '0.8940'), ('PULL', 2, '0.9060'),
    }
    conflicting_reading = dict(reading, result_quote=result['quote'], protocol='Other Networks')
    assert result['quote'] in flow.sota._flat(selected[1]['text'])
    ranked, provisional = vision.verified_and_provisional(
        [conflicting_reading], plan, selected, {'paper': row}, {'paper': []}, set(),
        query='Compare PULL on Economic Networks.',
    )
    assert ranked == []
    assert [(item.model, item.score, item.page, item.protocol) for item in provisional] == [
        ('PULL', '0.9060', 2, 'Economic Networks'),
    ]
