import asyncio

import httpx

from app.papers import benchmark_search as flow
from app.papers import benchmark_text
from app.papers.benchmark_models import BenchmarkPlan


def test_catalog_table_is_the_same_full_text_source_for_bibliography_and_sota(monkeypatch):
    plan = BenchmarkPlan(name="CedarQA", seed_title="Dataset paper", task="Question answering",
                         terms=["question answering"], metrics=["accuracy"])
    raw = {"paperId": "cedar", "title": "Cedar result", "externalIds": {"ArXiv": "2501.00001"}}
    markdown = """# Cedar result

The CedarNet authors evaluated their system on the public dataset and report the official test results below.Table 2. Accuracy on the CedarQA test set.

<table><tr><th>Model</th><th>Accuracy</th></tr>
<tr><td>CedarNet (Ours)</td><td>81.42%</td></tr></table>
"""
    requested = []

    def respond(request):
        requested.append(str(request.url))
        if request.url.host == "paperswithcode.co":
            return httpx.Response(200, text=markdown)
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

    assert ordinary["full_text_source"] == leader["full_text_source"] == "paperswithcode_markdown"
    assert not timed_out
    assert document[2][0]["rows"][1] == ["CedarNet (Ours)", "81.42%"]
    assert any("81.42%" in source["text"] and source.get("url") for source in sources)
    assert requested == ["https://paperswithcode.co/api/v1/research/papers/2501.00001/read"] * 2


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
