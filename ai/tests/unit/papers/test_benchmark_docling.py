import asyncio
from threading import Event, Lock

import pymupdf
import pytest

from app.papers import benchmark_baseline_vision as reader, benchmark_docling as docling
from app.papers.benchmark_models import BenchmarkPlan


CAPTION = 'Table IV: Success rate on the WebArena test set'
HEADER = ['Method', 'GAIA', 'SR (%)']
PLAN = BenchmarkPlan(name='WebArena', task='Web agents', seed_title='WebArena', terms=['web agents'],
                     metrics=['Task success rate'])


@pytest.mark.parametrize('pages, timeout', [([1], 25), ([1, 2], 45)])
def test_docling_budget_steps_up_for_continuations(monkeypatch, pages, timeout):
    monkeypatch.setattr(docling.settings, 'm3_docling_models_path', 'configured')
    monkeypatch.setattr(docling, '_read', lambda *_: ['table'])
    wait_for = asyncio.wait_for

    async def observe(job, seconds):
        assert seconds == timeout
        return await wait_for(job, seconds)

    monkeypatch.setattr(docling.asyncio, 'wait_for', observe)
    assert asyncio.run(docling.read_tables(b'pdf', pages)) == ['table']


@pytest.mark.parametrize("releases_slot", [True, False])
def test_docling_waits_briefly_after_an_earlier_parse_times_out(monkeypatch, releases_slot):
    release = Event()
    calls = []

    def native(pdf, pages, _models):
        calls.append((pdf, pages))
        if pdf == b"previous":
            release.wait(2)
        return [pages]

    async def release_shortly():
        await asyncio.sleep(.02)
        release.set()

    async def run():
        try:
            with pytest.raises(TimeoutError):
                await docling.read_tables(b"previous", [5])
            assert docling._slot.locked()
            if releases_slot:
                asyncio.create_task(release_shortly())
                assert await docling.read_tables(b"next", [12]) == [[12]]
            else:
                with pytest.raises(RuntimeError, match="Docling parser is busy"):
                    await docling.read_tables(b"next", [12])
                assert docling._slot.locked()
        finally:
            release.set()

    monkeypatch.setattr(docling.settings, "m3_docling_models_path", "configured")
    monkeypatch.setattr(docling, "_slot", Lock())
    monkeypatch.setattr(docling, "_read", native)
    monkeypatch.setattr(docling, "_SINGLE_PAGE_TIMEOUT_SECONDS", .12)
    monkeypatch.setattr(docling, "_SLOT_WAIT_SECONDS", .08, raising=False)
    monkeypatch.setattr(docling, "_SLOT_POLL_SECONDS", .005, raising=False)
    asyncio.run(run())
    expected = [(b"previous", [5]), (b"next", [12])] if releases_slot else [(b"previous", [5])]
    assert calls == expected


@pytest.mark.parametrize('name, task, metric, first, second', [
    ('CountQA', 'Visual object counting on the Focused and Cluttered image subsets', 'EM',
     'Performance of 15 MLLMs on CountQA ranked by EM',
     'Detailed model performance on CountQA, broken down by "Focused" and "Cluttered" image subsets'),
    ('TabArena', 'Tabular prediction across the full TabArena suite', 'Elo',
     'Performance on the regression subset of TabArena. We compare models by Elo',
     'Overall performance on TabArena. We compare models by Elo'),
])
def test_page_selector_matches_the_requested_table_scope(name, task, metric, first, second):
    plan = PLAN.model_copy(update={'name': name, 'task': task, 'metrics': [metric]})
    with pymupdf.open() as document:
        page = document.new_page()
        page.insert_textbox(pymupdf.Rect(30, 50, 565, 120), f'Table 2. {first}.')
        page.insert_text((30, 130), f'{name} author measurements {metric} 42.93 23.4 29.2 32.4')
        page = document.new_page()
        page.insert_textbox(pymupdf.Rect(30, 535, 565, 620), f'Table 4. {second}.')
        page.insert_text((30, 640), f'Model              {metric}            31.91   28.55')
        page = document.new_page()
        page.insert_text((30, 70), 'Table 4. (continued)')
        candidates = reader._candidates(document, plan, f'Find author measurements on {name}.')
        assert reader._select_pages(document, candidates, ()) == [2, 3]


@pytest.mark.parametrize('kind, expected', [('repeated', True), ('unlabeled', True), ('new caption', False),
                                             ('reordered', False), ('new section', False), ('trailing caption', True)])
def test_continuation_verifies_score_on_its_physical_page(monkeypatch, kind, expected):
    trailing = kind == 'trailing caption'
    with pymupdf.open() as document:
        left = document.new_page(width=600, height=800)
        if not trailing:
            left.insert_text((45, 613), CAPTION)
        right = document.new_page(width=600, height=800)
        left = document[0]

        def insert(page, y, row):
            for x, value in zip((45, 260, 405), row, strict=True):
                page.insert_text((x, y), value)

        left_rows = [HEADER, ['Comparator A', '30.0', '24.0'], ['Comparator B', '31.0', '28.0']]
        right_header = ['Method', 'SR (%)', 'GAIA'] if kind == 'reordered' else HEADER
        right_rows = [['Cedar (ours)', '45.2', '32.8'], ['Comparator C', '31.0', '22.0']]
        if trailing:
            left_rows[1], right_rows[0] = right_rows[0], left_rows[1]
            right.insert_text((45, 157), CAPTION)
        if kind != 'unlabeled':
            right_rows.insert(0, right_header)
        if kind == 'new caption':
            right.insert_text((45, 50), 'Table V: Ablation results')
        if kind == 'new section':
            right.insert_text((45, 50), '5. Evaluation')
        for page, rows, start in ((left, left_rows, 645), (right, right_rows, 80)):
            for index, row in enumerate(rows):
                insert(page, start + 23 * index, row)
        pdf = document.tobytes()

    def fragment(page, caption, rows, bbox):
        return {'page': page, 'anchor': f'page={page}', 'caption': caption, 'rows': rows, 'bbox': bbox}

    fragments = [fragment(1, '' if trailing else CAPTION, left_rows, (45, 633, 440, 695)),
                 fragment(2, CAPTION if trailing else '', right_rows, (45, 67, 440, 131))]
    if not expected:
        with pymupdf.open(stream=pdf, filetype='pdf') as document:
            assert docling.link_continuations(document, fragments) == fragments[:1]

    async def read_tables(data, selected):
        if expected:
            assert selected == [1, 2]
        with pymupdf.open(stream=data, filetype='pdf') as document:
            return docling.link_continuations(document, [row for row in fragments if row['page'] in selected])

    async def no_images(*args, **kwargs):
        return []

    monkeypatch.setattr(reader, 'read_docling_tables', read_tables)
    monkeypatch.setattr(reader, 'read_document_tables', lambda *args, **kwargs: [])
    monkeypatch.setattr(reader.vision, 'read_images', no_images)
    rows = asyncio.run(reader.read_baselines(None, PLAN, 'Find WebArena results.', 'paper', 'Cedar report',
                                            'https://example.org/paper.pdf', pdf))
    page = 1 if trailing else 2
    assert [(row.score, row.page, row.table, row.source_url) for row in rows] == (
        [('32.8', page, 'Table IV', f'https://example.org/paper.pdf#page={page}')] if expected else [])
