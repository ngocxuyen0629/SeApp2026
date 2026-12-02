import asyncio
from datetime import date
from types import SimpleNamespace

import pymupdf
import pytest
import httpx

from app.papers import benchmark_baseline_vision as visual
from app.papers import benchmark_search as flow
from app.papers.benchmark_baseline import BaselineMeasurement
from app.papers.benchmark_models import BenchmarkPlan


PLAN = BenchmarkPlan(name='Video-MME', task='Video question answering', seed_title='Origin',
                     terms=['video question answering'], metrics=['Accuracy'])
QUERY = 'Compare accuracy without subtitles.'


def document(benchmark='Video-MME'):
    with pymupdf.open() as pdf:
        for index in range(4):
            page = pdf.new_page()
            page.insert_text((40, 40), f'Table {index + 1}: Cedar performance on {benchmark}')
            page.insert_text((40, 60), 'Benchmark       Cedar-7B       Other-7B')
            page.insert_text((40, 80), f'{benchmark} w/o sub.    65.1        73.3')
            page.insert_text((40, 100), f'{benchmark} w sub.      71.6        79.1')
        return pdf.tobytes()


@pytest.mark.parametrize(('positive', 'expected'), [([], []), ([2], [2]), ([1, 2, 3, 4], [1, 2])])
def test_clef_passes_at_most_two_positive_pages_to_luna(monkeypatch, caplog, positive, expected):
    calls = []

    async def decide(client, rows, instruction, criteria):
        return {row['id']: ('table' if row['id'] in positive else 'other', None) for row in rows}

    async def luna(plan, query, pages, *, baseline=False):
        assert baseline
        calls.append([page['page'] for page in pages])
        return []

    monkeypatch.setattr(visual.models, 'decide', decide)
    monkeypatch.setattr(visual.vision, 'read_images', luna)
    with caplog.at_level('INFO'):
        asyncio.run(visual.read_baselines(object(), PLAN, QUERY, 'paper', 'Cedar Technical Report',
                                          'https://arxiv.org/pdf/2501.12345', document()))
    assert calls == ([expected] if expected else [])
    assert f'clef.selection paper=paper selected={expected} status=ok' in caplog.text
    assert ('luna.result paper=paper status=ok returned=0 accepted=0' in caplog.text) == bool(expected)


@pytest.mark.parametrize('clef_choices', [[], [2], [1, 2]])
def test_overall_table_keeps_the_author_row_and_recovers_a_missed_page(monkeypatch, clef_choices):
    plan = PLAN.model_copy(update={'name': 'WebArena', 'metrics': ['Task success rate']})
    caption = ('Table 1: Performance of Cedar compared to baselines on the test sets of GAIA and WebArena. '
               'The numbers denote exact task completion rate as a percentage.')
    with pymupdf.open() as pdf:
        page = pdf.new_page(width=720)
        page.insert_textbox(pymupdf.Rect(40, 30, 700, 125), caption)
        page.insert_text((45, 135), 'Method                              GAIA                  WebArena')
        for index in range(15):
            page.insert_text((45, 155 + index * 13), f'Comparator {index:02d}                      42.1                  22.9')
        page.insert_text((45, 365), 'Cedar (GPT-4o)                    35.4                  32.8')
        page = pdf.new_page()
        page.insert_text((45, 70), 'Table 2: WebArena results by category')
        page.insert_text((45, 95), 'Shopping    33.16')
        source = pdf.tobytes()

    async def decide(client, candidates, *_args):
        candidate = next(item for item in candidates if item['id'] == 1)
        assert '32.8' in candidate['abstract']
        return {item['id']: ('table' if item['id'] in clef_choices else 'other', None) for item in candidates}

    async def docling(pdf, selected):
        assert selected == ([1, 2] if len(clef_choices) == 2 else [1])
        return [{'caption': caption, 'page': 1, 'anchor': 'page=1',
                 'rows': [['Method', 'GAIA', 'WebArena'], ['Cedar (GPT-4o)', '35.4', '32.8']]}]

    monkeypatch.setattr(visual.models, 'decide', decide)
    monkeypatch.setattr(visual, 'read_docling_tables', docling)
    result = asyncio.run(visual.read_baselines(None, plan, 'Find the overall WebArena result.', 'paper',
                                             'Cedar: a web agent', 'https://example.org/paper.pdf', source))
    assert [(row.score, row.page) for row in result] == [('32.8', 1)]


@pytest.mark.parametrize(('parser_result', 'expected'), [('verified', ['35.8']), ('unverified', []), ('failed', [])])
def test_docling_verified_scores_bypass_luna_and_other_results_fall_back(monkeypatch, parser_result, expected):
    plan = PLAN.model_copy(update={'name': 'WebArena', 'metrics': ['Task success rate']})
    calls = []

    async def decide(client, rows, instruction, criteria):
        return {2: ('table', None)}

    async def parse(pdf, selected):
        calls.append(('docling', selected))
        if parser_result == 'failed':
            raise RuntimeError('parser unavailable')
        owner = 'Cedar (ours)' if parser_result == 'verified' else 'Other author'
        return [{'caption': 'Table 2: Success rate on WebArena', 'page': 2, 'anchor': 'page=2',
                 'rows': [['Method', 'SR (%)'], [owner, '35.8']]}]

    async def luna(plan, query, pages, *, baseline=False):
        assert baseline and pages[0]['png']
        calls.append(('luna', [page['page'] for page in pages]))
        return []

    monkeypatch.setattr(visual.models, 'decide', decide)
    monkeypatch.setattr(visual.vision, 'read_images', luna)
    monkeypatch.setattr(visual, 'read_docling_tables', parse)
    source = document('WebArena')
    result = asyncio.run(visual.read_baselines(object(), plan, 'Survey WebArena.', 'paper', 'Cedar Technical Report',
                                             'https://arxiv.org/pdf/2501.12345', source))
    assert [row.score for row in result] == expected
    assert calls == [('docling', [2])] + ([] if expected else [('luna', [2])])
    if result:
        assert result[0].source_url.endswith('#page=2')


def test_reading_uses_the_physical_page_and_rejects_the_wrong_subtitle_protocol():
    pages = [
        {'page': 13, 'text': 'Table 1: Cedar performance on video benchmarks\nSee Table 2 for Video-MME.'},
        {'page': 14, 'text': 'Table 2: Cedar performance on video benchmarks\nBenchmark           Cedar-7B  Other-7B\n'
                             'Video-MME w/o sub.   65.1    73.3\nVideo-MME w sub.   71.6    79.1'},
    ]
    pages[1]['layout'] = [
        [(10, 0, 20, 0, 'Benchmark'), (70, 0, 80, 0, 'Cedar-7B'), (100, 0, 110, 0, 'Other-7B')],
        [(70, 0, 80, 0, '65.1'), (100, 0, 110, 0, '73.3')],
        [(70, 0, 80, 0, '71.6'), (100, 0, 110, 0, '79.1')],
    ]
    raw = {'paper_id':'paper', 'dataset':'Video-MME', 'model':'Cedar-7B', 'score':'65.1', 'unit':'%',
           'metric':'Accuracy', 'owned':True, 'protocol':'without subtitles', 'figure':'Table 2',
           'result_quote':'Video-MME w/o sub. | 65.1 | 73.3'}
    result = visual.ground_baseline(PLAN, QUERY, 'paper', 'Cedar Technical Report', 'https://arxiv.org/pdf/2501.12345',
                                    pages, raw)
    assert result.page == 14 and result.table == 'Table 2'
    assert result.source_url.endswith('#page=14') and result.protocol == 'Without subtitles'
    crossed_quote = {**raw, 'result_quote': 'Video-MME w/o sub. 71.6 79.1'}
    grounded = visual.ground_baseline(PLAN, QUERY, 'paper', 'Cedar Technical Report',
                                      'https://arxiv.org/pdf/2501.12345', pages, crossed_quote)
    assert grounded.quote == 'Video-MME w/o sub. 65.1 73.3'
    for bad in ({'figure':'Table 1'}, {'score':'73.3'}, {'score':'71.6', 'result_quote':'Video-MME w sub. 71.6 79.1'}):
        assert visual.ground_baseline(PLAN, QUERY, 'paper', 'Cedar Technical Report',
                                      'https://arxiv.org/pdf/2501.12345', pages, {**raw, **bad}) is None


def test_named_subset_has_to_match_the_printed_table_row():
    plan = PLAN.model_copy(update={'name':'GPQA', 'metrics':['Pass@1']})
    page = {'page': 9,
            'text':'Table 3: Cedar performance\nBenchmark Cedar-7B\nGPQA Diamond (Pass@1) 71.5\nGPQA Extended (Pass@1) 68.2',
            'layout':[
                [(10, 0, 20, 0, 'Benchmark'), (70, 0, 80, 0, 'Cedar-7B')],
                [(70, 0, 80, 0, '71.5')], [(70, 0, 80, 0, '68.2')],
            ]}
    row = {'paper_id':'paper', 'dataset':'GPQA Diamond', 'model':'Cedar-7B', 'score':'71.5', 'unit':'%',
           'metric':'Pass@1', 'owned':True, 'figure':'Table 3', 'result_quote':'GPQA Diamond (Pass@1) 71.5'}
    args = (plan, 'Use the Diamond subset.', 'paper', 'Cedar Technical Report', 'https://arxiv.org/pdf/2501.12345', [page])
    assert visual.ground_baseline(*args, row).protocol == 'Diamond subset'
    wrong = {**row, 'dataset':'GPQA', 'score':'68.2', 'result_quote':'GPQA Extended (Pass@1) 68.2'}
    assert visual.ground_baseline(*args, wrong) is None
    for mode in ('thinking mode', 'non-thinking mode'):
        page['text'] = page['text'].replace(page['text'].splitlines()[0], f'Table 3: Cedar performance in {mode}')
        assert visual.ground_baseline(*args, row).protocol == f'Diamond subset · {mode.capitalize()}'


@pytest.mark.parametrize('hydrated, mismatched_title', [(True, False), (False, False), (False, True)])
def test_resolved_nomination_can_publish_a_pdf_baseline_for_the_papers_response(monkeypatch, hydrated, mismatched_title):
    seed = flow.row_from({'paperId': 'origin', 'title': PLAN.seed_title})
    row = flow.row_from({'paperId': 'paper', 'title': 'Cedar Technical Report', 'year': 2025,
                         'externalIds': {'ArXiv': '2501.12345'}})
    url = 'https://arxiv.org/pdf/2501.12345#page=14'
    with pymupdf.open() as pdf:
        pdf.new_page().insert_text((40, 40), row['title'])
        source_pdf = pdf.tobytes()
    pdf_started = asyncio.Event()

    async def retrieve(*args):
        return [], {}

    async def nominate(plan, seed, profile, model):
        title = 'Incorrect nominated title' if mismatched_title else row['title']
        return [flow.models.BibliographyEntry(title=title, arxiv=None if hydrated else 'ARXIV:2501.12345')] if model == flow.models.MODELS[0] else []

    async def resolve(*args):
        if hydrated:
            return [row], {}
        await asyncio.wait_for(pdf_started.wait(), .5)
        return [], {}

    async def verify(client, plan, rows, progress, **kwargs):
        progress(rows, [], {}, {})

    async def read_baselines(client, plan, query, paper_id, title, source_url, pdf):
        assert QUERY in query and paper_id in {row['id'], 'ARXIV:2501.12345'} and pdf == source_pdf
        assert title == row['title']
        return [BaselineMeasurement(paper_title=title, model='Cedar-7B', metric='Accuracy',
                                    split='', protocol='Without subtitles', score='65.1', unit='%',
                                    source_url=url, page=14, table='Table 8', quote='Video-MME w/o sub. 65.1')]

    monkeypatch.setattr(flow, 'retrieve', retrieve)
    monkeypatch.setattr(flow.models, 'nominate', nominate)
    monkeypatch.setattr(flow, 'resolve', resolve)
    monkeypatch.setattr(flow, 'verify', verify)
    async def download(client, identifier, *, pdf, priority=False):
        assert identifier == '2501.12345' and pdf and priority
        pdf_started.set()
        return url, source_pdf

    monkeypatch.setattr(flow.arxiv, 'download', download)
    async def abstract_metadata(client, identifier):
        assert mismatched_title and pdf_started.is_set()
        return {'title': row['title'], 'abstract': '', 'publicationDate': '2025-01-20'}
    monkeypatch.setattr(flow.arxiv, 'abstract_metadata', abstract_metadata)
    monkeypatch.setattr(visual, 'read_baselines', read_baselines)
    state = {'baseline_cutoff': '2025-01-01', 'baseline_visual_rows': []}

    @flow.entrypoint()
    async def search(_):
        await flow._verify_available(object(), PLAN, seed, {'query': QUERY}, date(2025, 1, 1),
                                     state, object(), None, None)
        return flow._result([(PLAN, state)], 10)

    response = asyncio.run(search.ainvoke({}))
    result = response.baselines[0].results[0]
    assert (result.model, result.score, result.page, result.source_url) == ('Cedar-7B', '65.1', 14, url)


def test_luna_baseline_prompt_prioritizes_final_authored_models(monkeypatch):
    prompts = []

    async def invoke(messages):
        prompts.append(messages[0].content)
        return SimpleNamespace(content='{"observations":[]}')

    def create(*, model, **kwargs):
        assert model == 'cx/gpt-6-luna'
        return SimpleNamespace(ainvoke=invoke)

    monkeypatch.setattr(visual.models, 'create_chat_model', create)
    page = {'paper_id':'paper', 'paper_title':'Cedar', 'page':1, 'png':b'image'}
    asyncio.run(visual.vision.read_images(PLAN, QUERY, [page], baseline=True))
    assert 'final reported models first' in prompts[0]
    assert 'Skip intermediate training checkpoints' in prompts[0]


def test_doi_search_keeps_recent_arxiv_results_with_metrics_near_the_benchmark():
    plan = PLAN.model_copy(update={'name':'FLEURS', 'metrics':['word error rate (WER)']})

    def entry(doi, day, abstract):
        return {'attributes':{'doi':doi, 'titles':[{'title':doi}], 'dates':[{'date':day, 'dateType':'Submitted'}],
                              'descriptions':[{'descriptionType':'Abstract', 'description':abstract}]}}

    def respond(request):
        assert request.url.host == 'api.datacite.org'
        assert 'FLEURS' in request.url.params['query'] and 'WER' in request.url.params['query']
        return httpx.Response(200, json={'data':[
            entry('10.48550/arxiv.2412.12345','2024-12-05','FLEURS WER improves from 12% to 9%.'),
            entry('10.48550/arxiv.2510.12345','2025-10-05','We use FLEURS to train spoken language encoders.'),
            entry('10.48550/arxiv.2504.12345','2025-04-03','On FLEURS WER improves from 12% to 9%.'),
            entry('10.5281/zenodo.12345','2025-10-04','FLEURS WER is 5%.'),
        ]})

    async def search():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await flow.catalog.arxiv_abstract_leads(client, plan, date(2025, 1, 1))
    results = asyncio.run(search())
    assert [(row[0],row[2]) for row in results] == [('2504.12345','2025-04-03')]


def test_date_lower_bound_is_used_without_inventing_a_publication_day():
    row = flow._direct_arxiv_row('2506.12345', 'Cedar Technical Report')
    seed = flow.row_from({'paperId':'seed', 'title':'Origin'})
    assert row['publication_date'] is None
    assert flow.eligible(row, seed, date(2025, 6, 1))
    assert not flow.eligible(row, seed, date(2025, 6, 2))


def test_pdf_identity_requires_the_nominated_title():
    with pymupdf.open() as pdf:
        page = pdf.new_page()
        page.insert_text((40, 40), 'A verifiable paper title')
        source = pdf.tobytes()
    assert visual.matches_pdf_title(source, 'A Verifiable Paper Title')
    assert not visual.matches_pdf_title(source, 'A different paper title')
