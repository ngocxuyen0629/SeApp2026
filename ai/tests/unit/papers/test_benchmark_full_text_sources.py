import asyncio
from contextlib import asynccontextmanager

import httpx
import pytest

from app.papers import benchmark_search as flow
from app.papers import benchmark_text
from app.papers.benchmark_models import BenchmarkPlan


def test_direct_arxiv_pdf_is_the_same_full_text_source_for_bibliography_and_sota(monkeypatch):
    plan = BenchmarkPlan(name="CedarQA", seed_title="Dataset paper", task="Question answering",
                         terms=["question answering"], metrics=["accuracy"])
    raw = {"paperId": "cedar", "title": "Cedar result", "externalIds": {"ArXiv": "2501.00001"}}
    rows = [['Model', 'Accuracy'], ['CedarNet (Ours)', '81.42%']]
    monkeypatch.setattr(flow, 'read_pdf_structure', lambda *_: ('Cedar result paper', [{
        'caption': 'Table 2. Accuracy on the CedarQA test set.', 'rows': rows, 'page': 2, 'anchor': 'page=2',
    }]))
    monkeypatch.setattr(flow.arxiv, '_pace', lambda *_args, **_opts: asyncio.sleep(0, True))
    requested = []

    def respond(request):
        requested.append(str(request.url))
        if request.url.path == "/pdf/2501.00001":
            return httpx.Response(200, content=b"%PDF-fixture")
        return httpx.Response(404)

    monkeypatch.setattr(benchmark_text, "_is_public_http_url", lambda _: True)
    monkeypatch.setattr(flow.settings, "fulltext_cache_path", None)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            ordinary = flow.row_from(raw)
            leader = flow.row_from(raw)
            document = await flow._read_full_text(ordinary, plan, client, asyncio.Lock())
            sources, timed_out = await flow._sota_sources(leader, plan, client, asyncio.Lock())
            return ordinary, leader, document, sources, timed_out

    ordinary, leader, document, sources, timed_out = asyncio.run(run())

    assert ordinary["full_text_source"] == leader["full_text_source"] == "arxiv_pdf"
    assert not timed_out
    assert document[2][0]["rows"][1] == ["CedarNet (Ours)", "81.42%"]
    assert any("81.42%" in source["text"] and source.get("url") for source in sources)
    assert [url for url in requested if 'arxiv.org/pdf' in url] == ["https://arxiv.org/pdf/2501.00001"] * 2


@pytest.mark.parametrize("first_response", ["publisher_pdf", "publisher_html", "wrong_pdf"])
def test_known_arxiv_races_verified_publisher_pdf(monkeypatch, first_response):
    plan = BenchmarkPlan(name="CedarQA", seed_title="Dataset paper", task="Question answering",
                         terms=["question answering"], metrics=["accuracy"])
    publisher = "https://publisher.example/cedar"
    arxiv = "https://arxiv.org/pdf/2501.00001"
    title = "Cedar Result Paper"
    row = flow.row_from({"paperId": "cedar", "title": title, "externalIds": {"ArXiv": "2501.00001"}})
    monkeypatch.setattr(flow.settings, "fulltext_cache_path", None)
    monkeypatch.setattr(flow.arxiv, "_pace", lambda *_args, **_opts: asyncio.sleep(0, True))
    monkeypatch.setattr(benchmark_text, "_is_public_http_url", lambda _: True)
    monkeypatch.setattr(flow, "read_pdf_structure",
                        lambda pdf, *_: ("Different Paper" if b"wrong" in pdf else title, []))

    async def run():
        arxiv_started = asyncio.Event()
        publisher_replied = asyncio.Event()
        cancelled = asyncio.Event()

        async def respond(request):
            if request.url.host == "api.openalex.org":
                await asyncio.wait_for(arxiv_started.wait(), 0.5)
                return httpx.Response(200, json={"title": title, "doi": "https://doi.org/10.48550/arxiv.2501.00001", "locations": [
                    {"pdf_url": publisher, "is_oa": True},
                ]})
            if str(request.url) == publisher:
                publisher_replied.set()
                body = {
                    "publisher_pdf": b"%PDF-publisher",
                    "publisher_html": b"<html>verified article</html>",
                    "wrong_pdf": b"%PDF-wrong",
                }[first_response]
                return httpx.Response(200, content=body)
            assert str(request.url) == arxiv
            arxiv_started.set()
            try:
                await asyncio.wait_for(publisher_replied.wait(), 0.5)
                if first_response == "publisher_pdf":
                    await asyncio.Future()
            except asyncio.CancelledError:
                cancelled.set()
                raise
            return httpx.Response(200, content=b"%PDF-arxiv")

        async def parse_html(*_args):
            return (title, []), None

        monkeypatch.setattr(flow, "_parse_journal_html", parse_html)
        captured = []
        token = flow._SOTA_CAPTURE.set(captured)
        try:
            async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
                document = await flow._read_full_text(row, plan, client, asyncio.Lock())
        finally:
            flow._SOTA_CAPTURE.reset(token)
        return document, captured, cancelled.is_set()

    document, captured, cancelled = asyncio.run(run())
    if first_response == "publisher_pdf":
        assert document[0] == publisher
        assert captured == [(publisher, b"%PDF-publisher")]
        assert cancelled
    else:
        assert document[0] == arxiv
        assert captured == [(arxiv, b"%PDF-arxiv")]


@pytest.mark.parametrize("slow_lane", ["arxiv", "publisher", "whole_search"])
def test_sota_pauses_only_its_own_budget_during_arxiv_queue(monkeypatch, slow_lane):
    plan = BenchmarkPlan(name="CedarQA", seed_title="Dataset paper", task="Question answering",
                         terms=["question answering"], metrics=["accuracy"])
    row = flow._direct_arxiv_row("2501.00001", "Cedar result")
    arxiv_url = "https://arxiv.org/pdf/2501.00001"

    @asynccontextmanager
    async def short_sota_budget(seconds, **options):
        async with benchmark_text.document_read_budget(.08 if seconds == 9 else seconds, **options):
            yield

    async def publisher(*_args, **_options):
        if slow_lane == "publisher":
            await asyncio.sleep(.2)

    def respond(request):
        assert str(request.url) == arxiv_url
        return httpx.Response(200, content=b"%PDF-fixture" if slow_lane != "publisher" else b"")

    async def run():
        limit = .08 if slow_lane == "whole_search" else 1
        next_start = flow.arxiv.monotonic() + .2 if slow_lane != "publisher" else 0
        monkeypatch.setattr(flow.arxiv, "_next_request", {"fulltext": next_start})
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client, benchmark_text.document_read_budget(limit):
            return await flow._sota_sources(row, plan, client, asyncio.Lock())

    monkeypatch.setattr(flow, "document_read_budget", short_sota_budget)
    monkeypatch.setattr(flow, "_read_openalex", publisher)
    monkeypatch.setattr(flow, "_read_arxiv_html", lambda *_args, **_options: asyncio.sleep(0))
    monkeypatch.setattr(flow, "read_pdf_structure", lambda *_: ("Cedar result on CedarQA with 81.42% accuracy", []))
    monkeypatch.setattr(benchmark_text, "_is_public_http_url", lambda _: True)
    monkeypatch.setattr(flow.settings, "fulltext_cache_path", None)

    if slow_lane == "whole_search":
        with pytest.raises(TimeoutError):
            asyncio.run(run())
    else:
        sources, timed_out = asyncio.run(run())
        assert timed_out == (slow_lane == "publisher")
        assert any(source.get("url") == arxiv_url for source in sources) == (slow_lane == "arxiv")


@pytest.mark.parametrize("arxiv_first", [True, False])
@pytest.mark.parametrize("publisher_source", ["openalex", "semantic_scholar"])
def test_html_fallback_keeps_arxiv_tables_independent_of_completion_order(monkeypatch, arxiv_first, publisher_source):
    plan = BenchmarkPlan(name="CedarQA", seed_title="Dataset paper", task="Question answering",
                         terms=["question answering"], metrics=["accuracy"])
    row = flow._direct_arxiv_row("2501.00001", "Cedar result")
    arxiv_url = "https://arxiv.org/html/2501.00001"
    url = "https://publisher.example/cedar"
    tables = [{"caption": "Table 1. CedarQA test accuracy", "rows": [["Model", "Accuracy"], ["CedarNet", "81.42%"]]}]

    async def run():
        first = asyncio.Event()

        async def arxiv_html(*_args, **_options):
            if arxiv_first:
                first.set()
            else:
                await first.wait()
            return arxiv_url, "Cedar result", tables

        async def publisher(*_args, **_options):
            if arxiv_first:
                await first.wait()
            else:
                first.set()
            return (url, "Cedar result", []), "html", url

        monkeypatch.setattr(flow, "_read_arxiv_html", arxiv_html)
        if publisher_source == "semantic_scholar":
            row["pdf_urls"] = [url]
            monkeypatch.setattr(flow, "_download", publisher)
            monkeypatch.setattr(flow, "_read_openalex", lambda *_args, **_options: asyncio.sleep(0))
        else:
            monkeypatch.setattr(flow, "_read_openalex", publisher)
        return await flow._read_full_text(row, plan, object(), asyncio.Lock())

    monkeypatch.setattr(flow.arxiv, "download", lambda *_args, **_options: asyncio.sleep(0))
    monkeypatch.setattr(flow.settings, "fulltext_cache_path", None)
    assert asyncio.run(run()) == (arxiv_url, "Cedar result", tables)
    assert row["full_text_source"] == "arxiv_html"


@pytest.mark.parametrize("openalex_evidence", [False, True])
def test_html_publisher_selection_uses_evidence_then_provider(monkeypatch, openalex_evidence):
    plan = BenchmarkPlan(name="CedarQA", seed_title="Dataset paper", task="Question answering",
                         terms=["question answering"], metrics=["accuracy"])
    url = "https://publisher.example/cedar"
    row = flow.row_from({"paperId": "cedar", "title": "Cedar result",
                         "externalIds": {"ArXiv": "2501.00001"}, "openAccessPdf": {"url": url}})
    document = (url, "Cedar result", [])
    other_url = "https://repository.example/cedar"
    other_document = (other_url, "Cedar result", [{"caption": "CedarQA test accuracy"}] if openalex_evidence else [])
    monkeypatch.setattr(flow, "_download", lambda *_args, **_options: asyncio.sleep(0, (document, "html", url)))
    monkeypatch.setattr(flow, "_read_openalex", lambda *_args, **_options: asyncio.sleep(
        0, (other_document, "html", other_url)))
    monkeypatch.setattr(flow.arxiv, "download", lambda *_args, **_options: asyncio.sleep(0))
    monkeypatch.setattr(flow, "_read_arxiv_html", lambda *_args, **_options: asyncio.sleep(0))
    monkeypatch.setattr(flow.settings, "fulltext_cache_path", None)
    assert asyncio.run(flow._read_full_text(row, plan, object(), asyncio.Lock())) == (
        other_document if openalex_evidence else document
    )
    assert row["full_text_source"] == ("openalex_html" if openalex_evidence else "semantic_scholar_html")


@pytest.mark.parametrize("provider", ["indexed", "openalex"])
@pytest.mark.parametrize("external_timeout", [False, True])
def test_verified_landing_page_survives_only_the_provider_timeout(monkeypatch, provider, external_timeout):
    plan = BenchmarkPlan(name="CedarQA", seed_title="Dataset paper", task="Question answering",
                         terms=["question answering"], metrics=["accuracy"])
    landing = "https://publisher.example/cedar"
    row = flow.row_from({"paperId": "cedar", "title": "Cedar result", "openAccessPdf": {"url": landing}})
    document = ("Cedar result on CedarQA with 81.42% accuracy", [])

    @asynccontextmanager
    async def short_provider_budget(seconds, **options):
        async with benchmark_text.document_read_budget(.08 if seconds == 7 else seconds, **options):
            yield

    async def fetch(_client, url, **_options):
        if url == landing:
            return url, b"<article>Cedar result</article>"
        assert url == "https://publisher.example/paper.pdf"
        await asyncio.sleep(.25)
        return url, b"%PDF-fixture"

    async def run():
        async with asyncio.timeout(.04 if external_timeout else 1):
            if provider == "indexed":
                return await flow._download(row, object(), plan, set(), prefer_pdf=True)
            return await flow._read_openalex(row, plan, object(), set(), prefer_pdf=True)

    monkeypatch.setattr(flow, "document_read_budget", short_provider_budget)
    monkeypatch.setattr(flow.open_copies, "document_read_budget", short_provider_budget, raising=False)
    monkeypatch.setattr(flow.open_copies, "fetch_benchmark_resource", fetch)
    monkeypatch.setattr(flow.open_copies, "_openalex_urls", lambda *_args, **_options: asyncio.sleep(0, [landing]))
    monkeypatch.setattr(flow, "_parse_journal_html", lambda *_args: asyncio.sleep(0, (document, "/paper.pdf")))

    if external_timeout:
        with pytest.raises(TimeoutError):
            asyncio.run(run())
    else:
        assert asyncio.run(run()) == ((landing, *document), "html", landing)


def test_pdf_caption_can_reach_last_rows_of_a_long_table():
    import pymupdf

    with pymupdf.open() as pdf:
        page = pdf.new_page()
        page.insert_text((45, 70), "Table 1. Cityscapes results on the validation and test sets.")
        page.insert_text((45, 93), "Method")
        page.insert_text((300, 93), "mIoU (val)")
        page.insert_text((410, 93), "mIoU (test)")
        for position in range(12):
            y = 108 + 12 * position
            page.insert_text((45, y), "Baseline" if position < 11 else "CedarNet (Ours)")
            page.insert_text((300, y), "85.14" if position == 11 else "72.00")
            page.insert_text((410, y), "83.58" if position == 11 else "69.00")
        page.insert_text((45, 265), "Table 2. Resource usage for other methods.")
        _, tables = flow.read_pdf_structure(pdf.tobytes(), "Cityscapes", ["mIoU"])

    table = next(table for table in tables if table["caption"].startswith("Table 1."))
    assert table["rows"][-1] == ["CedarNet (Ours)", "85.14", "83.58"]


def test_retrieval_hydrates_catalog_papers_and_keeps_the_existing_date_filter(monkeypatch):
    from datetime import date

    plan = BenchmarkPlan(name="CedarQA", seed_title="Dataset paper", task="Question answering",
                         terms=["question answering"], metrics=["accuracy"])
    seed = flow.row_from({"paperId": "seed", "title": plan.seed_title})
    request_ids = ["ARXIV:2505.00001", "ARXIV:2101.00001"]

    async def fetch_catalog(_client, _plan, _cutoff):
        return request_ids

    async def scholar(_client, route, *, params=None, body=None):
        if route == "/paper/batch":
            assert body == {"ids": request_ids}
            return [
                {"paperId": "catalog-new", "title": "Cedar test study", "publicationDate": "2025-05-15"},
                {"paperId": "catalog-old", "title": "Old Cedar report", "publicationDate": "2021-01-15"},
            ]
        return {"data": []}

    monkeypatch.setattr(flow.catalog, "paper_ids", fetch_catalog)
    monkeypatch.setattr(flow, "scholar", scholar)

    ids, index = asyncio.run(flow.retrieve(None, plan, seed, date(2025, 1, 1)))

    paper, = ids
    assert index[paper]["id"] == "catalog-new"


def test_ranked_lanes_retain_direct_arxiv_leads_when_scholar_hydration_is_unavailable(monkeypatch):
    from datetime import date

    plan = BenchmarkPlan(name="CedarQA", seed_title="Dataset paper", task="Question answering",
                         terms=["question answering"], metrics=["accuracy"])
    seed = flow.row_from({"paperId": "seed", "title": plan.seed_title})

    async def scholar(_client, route, *, params=None, body=None):
        assert route != '/paper/batch'
        return {"data": []}

    def respond(request):
        if request.url.path.endswith('/datasets/'):
            return httpx.Response(200, json={'results': [{'id': '29', 'name': 'CedarQA'}]})
        return httpx.Response(200, json={'results': [
            {'dataset_id': '29', 'paper_arxiv_id': '2505.00001', 'paper_title': 'CedarNet Report',
             'paper_published_date': '2025-05-01'},
            {'dataset_id': '29', 'paper_arxiv_id': '2407.00002', 'paper_title': 'An earlier paper',
             'paper_published_date': '2024-07-01'},
        ]})

    monkeypatch.setattr(flow, "scholar", scholar)

    async def run():
        token = flow._RANKED_CATALOG.set(True)
        try:
            async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
                return await flow.retrieve(client, plan, seed, date(2025, 1, 1))
        finally:
            flow._RANKED_CATALOG.reset(token)

    keys, index = asyncio.run(run())
    paper = index[keys[0]]
    assert paper['title'] == 'CedarNet Report' and paper['publication_date'] == '2025-05-01'
    assert paper['id'] == 'ARXIV:2505.00001'
    assert flow._result([(plan, {'candidates': [paper]})], 20).candidates[0].source_provider == 'arxiv'

    table = {'caption': 'Table 1. CedarQA benchmark results.', 'page': None, 'anchor': 'S3.T1', 'scope': 'Zero-shot',
             'rows': [['Model Name', 'CedarQA test accuracy'], ['CedarNet', '96.4']]}
    url = 'https://arxiv.org/html/2505.00001'
    proof = flow._paper_evidence(paper, plan, (url, 'CedarNet Report\nThe source paper.', [table]),
                                 official_origin='')[0]
    assert proof['official_test'] and proof['url'] == url + '#S3.T1'
    measurement, = proof['baseline_rows']
    assert measurement['source_url'] == url + '#S3.T1'
    assert measurement['protocol'] == 'Official test · Zero-shot'
    assert flow._paper_evidence(paper, plan, (url, 'An unrelated title\nOther text.', [table]),
                                official_origin='')[0] is None

def test_catalog_candidate_uses_direct_pdf_as_verified_score_evidence(monkeypatch):
    plan = BenchmarkPlan(name="CedarQA", seed_title="Dataset paper", task="Question answering",
                         terms=["question answering"], metrics=["accuracy"])
    row = {**flow._direct_arxiv_row("2501.00001", "Cedar result", "2025-01-17"), "catalog_direct": True}

    def respond(request):
        assert str(request.url) == 'https://arxiv.org/pdf/2501.00001'
        return httpx.Response(200, content=b'%PDF-fixture')

    monkeypatch.setattr(flow, 'read_pdf_structure', lambda *_: ('Cedar result', [{
        'caption': 'Table 2. Question answering on the CedarQA test set using the official evaluation protocol.',
        'page': 2, 'anchor': 'page=2', 'rows': [['Model', 'Accuracy (test)'], ['CedarNet (Ours)', '81.42%']],
    }]))
    monkeypatch.setattr(benchmark_text, "_is_public_http_url", lambda _: True)
    monkeypatch.setattr(flow.settings, "fulltext_cache_path", None)
    monkeypatch.setattr(flow.arxiv, "_pace", lambda *_args, **_opts: asyncio.sleep(0, True))
    monkeypatch.setattr(flow, "_read_openalex", lambda *_args, **_options: asyncio.sleep(0))

    async def run():
        flow._SURVEY_PDF_SLOT.set(asyncio.Semaphore(1))
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await flow._read_full_text(row, plan, client, asyncio.Lock())

    document = asyncio.run(run())
    assert document is not None
    proof, _ = flow._paper_evidence(row, plan, document)
    result, = proof["baseline_rows"]
    assert result["score"] == "81.42"
    assert result["source_url"] == "https://arxiv.org/pdf/2501.00001#page=2"
    assert flow._paper_evidence({**row, "title": "Different paper"}, plan, document) == (None, None)
    assert flow._paper_evidence({**row, "arxiv_id": "2501.00002"}, plan, document) == (None, None)


def test_survey_can_fall_back_to_known_arxiv_html(monkeypatch):
    plan = BenchmarkPlan(name='CedarQA', seed_title='Dataset paper', task='Question answering',
                         terms=['question answering'], metrics=['accuracy'])
    row = flow._direct_arxiv_row('2501.00001', 'Cedar result', '2025-01-17')
    document = ('https://arxiv.org/html/2501.00001', 'Cedar result', [{'rows': [['Accuracy']]}])

    async def other(*args, **kwargs):
        return None

    async def arxiv_html(client, identifier, **kwargs):
        assert identifier == row['arxiv_id']
        return document

    monkeypatch.setattr(flow, '_read_openalex', other)
    monkeypatch.setattr(flow.arxiv, 'download', lambda *args, **kwargs: asyncio.sleep(0, None))
    monkeypatch.setattr(flow, '_read_arxiv_html', arxiv_html)
    monkeypatch.setattr(flow.settings, 'fulltext_cache_path', None)

    async def run():
        token = flow._SURVEY_PDF_SLOT.set(asyncio.Semaphore(1))
        try:
            return await flow._read_full_text(row, plan, object(), asyncio.Lock())
        finally:
            flow._SURVEY_PDF_SLOT.reset(token)

    assert asyncio.run(run()) == document
    assert row['full_text_source'] == 'arxiv_html'


def test_survey_reuses_exact_arxiv_html_from_existing_document_cache(monkeypatch):
    plan = BenchmarkPlan(name='CedarQA', seed_title='Origin', task='Question answering',
                         terms=['question answering'], metrics=['accuracy'])
    row = flow._direct_arxiv_row('2501.00001', 'Cedar result', '2025-01-17')
    url = 'https://arxiv.org/html/2501.00001'

    async def lookup(doi, source_url):
        assert source_url == url
        return flow.fulltext_cache.CachedDocument(url, 'arxiv_html', 1, 'Cedar result', [])

    async def network(*args, **kwargs):
        raise AssertionError('Do not requeue the same source for arXiv')

    monkeypatch.setattr(flow.fulltext_cache, 'lookup_document', lookup)
    monkeypatch.setattr(flow, '_read_arxiv_html', network)
    monkeypatch.setattr(flow.markdown, 'read_paper', network)

    async def run():
        token = flow._SURVEY_PDF_SLOT.set(asyncio.Semaphore(1))
        try:
            return await flow._read_full_text(row, plan, object(), asyncio.Lock())
        finally:
            flow._SURVEY_PDF_SLOT.reset(token)

    assert asyncio.run(run()) == (url, 'Cedar result', [])
    assert row['full_text_source'] == 'arxiv_html'

@pytest.mark.parametrize('deferred', ['full_text_timed_out', 'full_text_deferred'])
def test_survey_rechecks_a_missing_document_only_when_the_benchmark_has_no_scores(monkeypatch, deferred):
    plan = BenchmarkPlan(name='WebArena', seed_title='Origin', task='Browser tasks', terms=['web agents'],
                         metrics=['success rate'])
    row = {**flow._direct_arxiv_row('2510.19838', 'Example result', '2025-10-22',
                                  'We evaluate on WebArena and achieve 35.8% success rate.'),
           deferred: True}
    variant = {**row, 'id': 'variant', 'arxiv_id': '2505.16421', 'citation_count': 500,
               'abstract': 'We evaluate on WebArena-Lite and achieve 45.8% success rate.'}
    state = {'candidates': [variant, row], 'verified': [], 'proof': {}, 'baseline_cutoff': '2025-01-01'}
    calls = []

    async def collect(rows, _plan, _client, _seconds):
        calls.append(rows)
        return {row['id']: ({'baseline_rows': [{'score': '35.8'}]}, None)}

    monkeypatch.setattr(flow, '_collect_pdf_evidence', collect)
    asyncio.run(flow._retry_survey_document(plan, object(), state))
    asyncio.run(flow._retry_survey_document(plan, object(), state))
    assert calls == [[row]]
    assert state['verified'] == [row]
    assert state['proof'][row['id']]['baseline_rows'] == [{'score': '35.8'}]


def test_caption_benchmark_accepts_only_declared_author_success_rows():
    plan = BenchmarkPlan(name='WebArena', seed_title='Dataset paper', task='Browser task completion',
                         terms=['web agents'], metrics=['Task success rate'])
    row = flow._direct_arxiv_row('2510.19838', 'Branch-and-Browse: Efficient Web Exploration', '2025-10-22')
    table = {'caption': 'Table 2: Comparison of the success rate (SR) of our method on the WebArena benchmark.',
             'anchor': 'S4.T2', 'page': None, 'rows': [
                 ['Method', 'Model', 'SR (%)', 'Shopping'],
                 ['Other method', 'GPT-4o', '19.2', '22.1'],
                 ['Branch-and-Browse (Ours)', 'GPT-4o', '35.8', '34.6'],
                 ['Branch-and-Browse + SteP (Ours)', 'GPT-4o', '39.8', '41.2'],
             ]}
    proof, _ = flow._paper_evidence(row, plan, ('https://arxiv.org/html/2510.19838', '', [table]))
    assert [item['score'] for item in (proof or {}).get('baseline_rows', [])] == ['35.8', '39.8']


def test_average_success_rate_is_grounded_when_prose_confirms_the_author_percentage():
    plan = BenchmarkPlan(name='WebArena', seed_title='Origin', task='Browser tasks', terms=['web agents'],
                         metrics=['success rate'])
    row = flow._direct_arxiv_row('2506.06698', 'Contextual Experience Replay for Self-Improvement', '2025-06-07')
    table = {'caption': 'Table 1: Success rates (SR) of published methods and CER on WebArena.',
             'anchor': 'S4.T1', 'page': None, 'rows': [
                 ['Method', 'Shopping', 'Average'], ['Other method', '25.0', '36.7'],
                 ['CERhybrid', '33.0', '36.7'], ['CERoffline', '33.0', '33.4'],
             ]}
    text = 'On WebArena, CER gets an average success rate of 36.7%.'
    proof, _ = flow._paper_evidence(row, plan, ('https://arxiv.org/html/2506.06698', text, [table]))
    rows = (proof or {}).get('baseline_rows', [])
    assert [(result['model'], result['score']) for result in rows] == [('CER hybrid', '36.7')]


def test_dataset_column_binds_task_completion_to_author_rows_and_test_split():
    plan = BenchmarkPlan(name="CedarQA", seed_title="Dataset paper", task="Question answering",
                         terms=["question answering"], metrics=["task success rate"])
    row = flow._direct_arxiv_row("2501.00001", "CedarNet: An Agent for CedarQA", "2025-01-17")
    caption = ("Table 1: Performance of CedarNet compared to relevant baselines on the test sets of "
               "CedarQA and OakQA. The numbers reported denote exact task completion rate as a percentage. "
               "All results for baselines are obtained from the corresponding benchmark leaderboard.")
    table = {"caption": caption, "page": None, "anchor": "T1",
             "rows": [["Method", "CedarQA", "CedarQA-Hard", "OakQA"],
                      ["Earlier system", "92.1", "79.0", "88.0"],
                      ["CedarNet (GPT-4o)", "41.2±5.3", "31.0", "37.6"]]}
    proof, _ = flow._paper_evidence(row, plan, ("https://arxiv.org/html/2501.00001", row["title"], [table]))

    result, = proof["baseline_rows"]
    assert (result["model"], result["split"], result["score"], result["unit"]) == (
        "CedarNet (GPT-4o)", "test", "41.2", "%")
    assert result["source_url"].endswith("#T1")
    assert "41.2" in result["quote"]
