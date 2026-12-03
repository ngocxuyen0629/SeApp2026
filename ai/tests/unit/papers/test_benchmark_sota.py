import asyncio
from datetime import date

import pytest
from pydantic import SecretStr

from app.papers import benchmark_search as flow
from app.papers.benchmark_models import BenchmarkPlan


def test_graph_retries_incomplete_sota_paper_without_repeat_search(monkeypatch):
    plan = BenchmarkPlan(name="Benchmark X", seed_title="Original paper", task="Speech recognition",
                         terms=["recognition"], metrics=["WER"])
    seed = flow.row_from({"paperId": "origin", "title": "Original paper", "publicationDate": "2018-01-01"})
    raw = [{"paperId": pid, "title": pid, "publicationDate": date.today().isoformat()}
           for pid in ("recovered", "readable", "stalled")]
    reads = []
    requests = []

    async def propose(_profile):
        return [plan]

    async def confirm(*_args):
        return seed

    async def scholar(_client, route, *, params, body=None):
        requests.append(route)
        if route == "/paper/batch":
            return [{"paperId": pid, "references": []} for pid in body["ids"]]
        return {"data": raw if params["publicationDateOrYear"].endswith(date.today().isoformat()) else []}

    async def sources(row, _plan, _client, _lane):
        pid = row["id"]
        reads.append(pid)
        if pid == "stalled" or (pid == "recovered" and reads.count(pid) == 1):
            return [], True
        table = {"caption": "Benchmark X speech recognition results under the official protocol.",
                 "page": 4, "rows": [["Model", "WER test (%)"], [pid + " (Ours)", "5.4" if pid == "recovered" else "8.7"]]}
        return flow.sota.table_sources(table, row, "https://example.org/" + pid), False

    async def extract(*_args, **_kwargs):
        return {"results": []}

    async def bibliography(*_args, **_kwargs):
        return None

    monkeypatch.setattr(flow.settings, "cloudflare_account_id", "fixture")
    monkeypatch.setattr(flow.settings, "cloudflare_api_token", SecretStr("fixture"))
    monkeypatch.setattr(flow.models, "propose", propose)
    monkeypatch.setattr(flow, "seed_for", confirm)
    monkeypatch.setattr(flow, "scholar", scholar)
    monkeypatch.setattr(flow, "_sota_sources", sources)
    monkeypatch.setattr(flow.models, "_json", extract)
    monkeypatch.setattr(flow, "_group", bibliography)

    monkeypatch.setattr(flow.catalog, 'discover', lambda _, plans: asyncio.sleep(0, plans))
    output = asyncio.run(flow.benchmark_search(flow.BenchmarkSearchRequest(query="Find the latest WER on Benchmark X.")))

    assert sorted(reads) == ["readable", "recovered", "recovered", "stalled", "stalled"]
    assert requests.count("/paper/search/bulk") == 2
    benchmark, = output.sota
    assert benchmark.status == "found" and benchmark.partial
    assert [(row.model, row.score, row.rank) for row in benchmark.results] == [
        ("recovered", "5.4", 1), ("readable", "8.7", 2),
    ]


def test_sota_finds_citing_papers_after_filtering_each_year(monkeypatch):
    plan = BenchmarkPlan(name="Benchmark X", seed_title="Original paper", task="Math reasoning",
                         terms=["Benchmark X grade-school math word problem solving", "Benchmark X 7B models"],
                         sota_terms=["mathematical reasoning"],
                         metrics=["accuracy"])
    seed = flow.row_from({"paperId": "origin", "title": "Original paper", "publicationDate": "2018-01-01"})
    older_paper = {"paperId": "older", "title": "Better mathematical reasoning", "publicationDate": "2024-02-05"}
    lookups, checked, shortlisted = [], [], []

    async def scholar(_client, route, *, params, body=None):
        if route == "/paper/batch":
            assert params["fields"] == "references.paperId"
            checked.extend(body["ids"])
            return [{"paperId": "older", "references": [{"paperId": "origin"}]}]
        assert route == "/paper/search/bulk"
        lookups.append(params["publicationDateOrYear"])
        if params["sort"] == "citationCount:desc":
            assert params["query"] == '"mathematical reasoning"'
        if params["sort"] == "citationCount:desc" and lookups[-1] == "2023-12-01:2024-11-30":
            return {"data": [older_paper]}
        return {"data": []}

    async def measure(rows, _plan, _seed, _client, _lane, _state, _examined, citations, *_args):
        shortlisted.extend(row["id"] for row in rows)
        assert citations == {"older"}

    monkeypatch.setattr(flow, "scholar", scholar)
    monkeypatch.setattr(flow, "_measure_sota_window", measure)
    snapshot = flow.sota.snapshot(plan, seed)
    snapshot.ranking_scope = "all_windows"
    asyncio.run(flow._sota_windows(None, None, plan, seed, None, {"sota": snapshot}, date(2026, 11, 30)))

    assert sorted(lookups) == sorted([f"{period.start}:{period.end}" for period in snapshot.windows] * 2)
    assert checked == shortlisted == ["older"]


@pytest.mark.parametrize('bibliography_only', [False, True])
def test_full_range_sota_reserves_an_image_for_recovery(monkeypatch, bibliography_only):
    plan = BenchmarkPlan(name="Benchmark X", seed_title="Original paper", task="Math reasoning",
                         terms=["mathematical reasoning"], metrics=["accuracy"])
    seed = flow.row_from({"paperId": "origin", "title": "Original paper", "publicationDate": "2018-01-01"})
    raw = [
        {"paperId": pid, "title": pid, "publicationDate": day, "citationCount": cited,
         "externalIds": {"DOI": "10.1000/" + pid}}
        for pid, day, cited in (("recent", "2026-06-01", 5), ("older-a", "2024-03-01", 25), ("older-b", "2024-06-01", 20))
    ]
    captures = []

    async def scholar(_client, route, *, params, body=None):
        if route == "/paper/batch":
            return []
        start, end = params["publicationDateOrYear"].split(":")
        pool = raw[1:2] if bibliography_only else raw
        return {"data": [row for row in pool if start <= row["publicationDate"] <= end]}

    async def sources(row, _plan, _client, _lane, capture):
        if capture:
            captures.append(row["id"])
        return [], False, ("https://example.org/" + row["id"], b"PDF") if capture else None

    async def images(rows, inputs, _measured, _plan, state, _citations, _client, *, deadline=None):
        seen = {row['id'] for row, (_, _, document) in zip(rows, inputs) if document}
        state['sota_visual_pages'] = state.get('sota_visual_pages', 0) + len(seen)
        state.setdefault('sota_visual_examined', set()).update(seen)
        return []

    monkeypatch.setattr(flow, "scholar", scholar)
    monkeypatch.setattr(flow, "_read_sota_sources", sources)
    monkeypatch.setattr(flow, "_image_evidence", images)
    snapshot = flow.sota.snapshot(plan, seed)
    snapshot.ranking_scope = "all_windows"
    state = {"sota": snapshot}

    async def search_then_recover():
        await flow._sota_windows(None, None, plan, seed, None, state, date(2026, 11, 30))
        assert captures == ["older-a"]
        if bibliography_only:
            state['verified'] = [flow.row_from(raw[-1])]
        await flow._recover_sota(None, None, plan, seed, None, state)

    asyncio.run(search_then_recover())
    assert captures == ["older-a", "older-b"]


def test_sota_recovery_prioritizes_a_task_shortlist_paper_also_verified_in_bibliography(monkeypatch):
    plan = BenchmarkPlan(name='Benchmark X', seed_title='Original paper', task='Math reasoning',
                         terms=['mathematical reasoning'], metrics=['accuracy'])
    snapshot = flow.sota.snapshot(plan, None)
    snapshot.ranking_scope = 'all_windows'
    snapshot.windows = list(flow.sota.windows(date(2026, 11, 30), None))
    seed = flow.row_from({'paperId': 'origin', 'title': 'Original paper'})
    frequent, supported = [flow.row_from({'paperId': pid, 'title': pid, 'publicationDate': '2024-06-01',
                                         'citationCount': cites, 'externalIds': {'ArXiv': identifier}})
                           for pid, cites, identifier in [('frequent', 2000, '2406.00001'), ('supported', 200, '2406.00002')]]
    frequent['sota_task_match'] = supported['sota_task_match'] = True
    measured = []

    async def measure(rows, *_args):
        measured.extend(row['id'] for row in rows)

    async def fallback(*_args, **_kwargs):
        return None

    monkeypatch.setattr(flow, '_measure_sota_window', measure)
    monkeypatch.setattr(flow, '_sota_windows', fallback)
    asyncio.run(flow._recover_sota(None, None, plan, seed, None, {
        'sota': snapshot, 'sota_visual_pages': 1, 'sota_visual_candidates': [frequent, supported],
        'verified': [supported],
    }))

    assert measured == ['supported']


def test_sota_falls_back_to_older_window_and_keeps_metrics_separate(monkeypatch):
    plan = BenchmarkPlan(name="Benchmark X", seed_title="Original paper", task="Image segmentation",
                         terms=["segmentation"], metrics=["mIoU"])
    seed = flow.row_from({"paperId": "origin", "title": "Original paper", "year": 2018})
    sources = {
        "a": ("2025-11-29", "Atlas", "mIoU", "test", "82.1"),
        "b": ("2025-03-01", "Beacon", "mIoU", "test", "80"),
        "c": ("2025-04-01", "Cobalt", "accuracy", "test", "96"),
        "d": ("2025-05-01", "Delta", "mIoU", "validation", "97"),
        "e": ("2026-06-01", "Echo", "mIoU", "test", "99"),
    }

    def raw(pid):
        published, model, metric, split, score = sources[pid]
        return {"paperId": pid, "title": model, "publicationDate": published, "year": int(published[:4]),
                "abstract": f"Our {model} reports {score}% {metric} on Benchmark X {split} using the official protocol."}

    windows = []

    async def scholar(client, route, *, params, body=None):
        if route == "/paper/batch":
            return [{"paperId": pid, "references": [{"paperId": "origin"}]} for pid in body["ids"] if pid in ("a", "b")]
        if params["sort"] == "citationCount:desc":
            return {"data": [raw(pid) for pid in ("a", "b")]} if params["publicationDateOrYear"].startswith("2024") else {"data": []}
        windows.append(params["publicationDateOrYear"])
        return {"data": [raw("e")] if len(windows) == 1 else [raw(pid) for pid in ("c", "d")]}

    async def extract(_prompt, payload, **options):
        rows = []
        for pid, source in payload["papers"].items():
            _, model, metric, split, score = sources[pid]
            rows.append({"paper_id": pid, "model": model, "metric": metric, "split": split,
                         "protocol": "official protocol", "score": "100" if pid == "e" else score,
                         "unit": "%", "direction": "higher", "source": 0,
                         "quote": source["sources"][0], "protocol_quote": source["sources"][0]})
        return {"results": rows}

    monkeypatch.setattr(flow, "scholar", scholar)
    monkeypatch.setattr(flow.models, "_json", extract)
    state = {}
    asyncio.run(flow._search_sota(None, None, plan, seed, None, state, today=date(2026, 11, 29)))

    assert windows == ["2025-11-30:2026-11-29", "2024-11-30:2025-11-29"]
    result = state["sota"]
    assert result.status == "found"
    assert result.origin_title == "Original paper"
    assert result.windows[-1].end == date(2025, 11, 29)
    assert {(r.model, r.metric, r.split, r.rank) for r in result.results} == {
        ("Atlas", "mIoU", "test", 1), ("Beacon", "mIoU", "test", 2),
        ("Cobalt", "accuracy", "test", 1), ("Delta", "mIoU", "validation", 1),
    }
    atlas = next(row for row in result.results if row.model == "Atlas")
    assert atlas.cites_origin and atlas.quote == raw("a")["abstract"]


def test_sota_stops_at_three_years_and_reports_failed_index_lookup(monkeypatch):
    plan = BenchmarkPlan(name="Benchmark X", seed_title="Original paper", task="Classification",
                         terms=["classification"], metrics=["accuracy"])
    seed = flow.row_from({"paperId": "origin", "title": "Original paper", "year": 2018})
    windows = []

    async def scholar(client, route, *, params):
        if params["sort"] == "citationCount:desc":
            return None
        windows.append(params["publicationDateOrYear"])
        return {"data": []}

    monkeypatch.setattr(flow, "scholar", scholar)
    state = {}
    asyncio.run(flow._search_sota(None, None, plan, seed, None, state, today=date(2026, 11, 29)))

    assert windows == ["2025-11-30:2026-11-29", "2024-11-30:2025-11-29", "2023-11-30:2024-11-29"]
    assert state["sota"].status == "incomplete"
    assert state["sota"].results == []


def test_rank_uses_metric_aliases_and_direction_without_mixing_protocols():
    from app.papers.benchmark_sota import RankedResult, rank_results

    def measured(model, metric, protocol, score):
        return RankedResult(paper_title=model, source_url="https://example.org/paper", publication_date=date(2025, 1, 1),
                            cites_origin=True, model=model, metric=metric, split="test", protocol=protocol,
                            score=score, unit="%", direction="lower", quote="Evidence", protocol_quote="Protocol")

    result = rank_results([
        measured("Atlas", "WER", "official protocol", "15"),
        measured("Beacon", "word error rate", "official protocol", "10"),
        measured("Cobalt", "WER", "external training data", "2"),
    ])

    assert {row.model: row.rank for row in result} == {"Atlas": 2, "Beacon": 1, "Cobalt": 1}


def test_table_evidence_keeps_each_score_with_its_own_split(monkeypatch):
    plan = BenchmarkPlan(name="Benchmark X", seed_title="Original paper", task="Image segmentation",
                         terms=["segmentation"], metrics=["mIoU"])
    row = flow.row_from({"paperId": "a", "title": "Atlas segmentation"})

    async def read(*args, **kwargs):
        return "https://example.org/atlas", "", [{
            "page": 8, "caption": "Benchmark X results",
            "rows": [["Method", "validation mIoU (%)", "test mIoU (%)"], ["Atlas", "86.2", "81.5"]],
        }]

    monkeypatch.setattr(flow, "_read_full_text", read)
    sources, _ = asyncio.run(flow._sota_sources(row, plan, None, None))

    assert [source["text"] for source in sources[1:]] == [
        "Benchmark X results\nAtlas | validation mIoU (%) | 86.2",
        "Benchmark X results\nAtlas | test mIoU (%) | 81.5",
    ]


@pytest.mark.parametrize(("suffix", "expected"), [("", "number"), ("%", "%")])
def test_missing_unit_is_inferred_from_the_quoted_score(suffix, expected):
    plan = BenchmarkPlan(name="Benchmark X", seed_title="Original paper", task="Image segmentation",
                         terms=["segmentation"], metrics=["mIoU"])
    row = flow.row_from({"paperId": "a", "title": "Atlas segmentation", "publicationDate": "2025-04-02"})
    text = f"Our Atlas model scored 85.14{suffix} mIoU on Benchmark X validation under the official protocol."
    observation = {"paper_id": "a", "model": "Atlas", "metric": "mIoU", "split": "validation",
                   "protocol": "official protocol", "protocol_quote": "the official protocol",
                   "score": "85.14", "unit": "", "direction": "higher", "source": 0, "quote": text}

    rows = flow.sota.extract_verified([observation], plan, {"a": row}, {"a": [{"text": text}]}, set())

    assert [(r.score, r.unit) for r in rows] == [("85.14", expected)]


def test_sota_rejects_another_papers_baseline_even_when_the_quote_is_truncated():
    plan = BenchmarkPlan(name='Cityscapes', seed_title='Original paper', task='Image segmentation',
                         terms=['segmentation'], metrics=['mIoU'])
    row = flow.row_from({'paperId': 'paper', 'title': 'DifferentMethod: A new method', 'publicationDate': '2025-04-02'})
    quote = 'BaselineNet achieves 88.5% mIoU on the Cityscapes test set using the official protocol.'
    result = {'paper_id': 'paper', 'model': 'BaselineNet', 'metric': 'mIoU', 'split': 'test',
              'protocol': 'official protocol', 'score': '88.5', 'unit': '%', 'direction': 'higher', 'source': 0,
              'quote': quote, 'protocol_quote': 'the official protocol'}
    sources = {'paper': [{'text': 'Previously published ' + quote}]}

    assert flow.sota.extract_verified([result], plan, {'paper': row}, sources, set()) == []


def test_sota_recovers_both_author_owned_table_scores_when_model_omits_them(monkeypatch):
    plan = BenchmarkPlan(name="Cityscapes", seed_title="Original paper", task="Semantic segmentation",
                         terms=["segmentation"], metrics=["mIoU"])
    seed = flow.row_from({"paperId": "origin", "title": "Original paper", "publicationDate": "2016-06-01"})
    paper = {"paperId": "afa", "title": "Dense Prediction With Attentive Feature Aggregation",
             "publicationDate": "2023-01-01"}
    tables = [{
        "page": 5, "caption": "Segmentation results on Cityscapes validation and testing sets. "
                              "We only compare to published methods without using extra segmentation datasets.",
        "rows": [["Method", "mIoU (val)", "mIoU (test)"], ["Baseline", "95.1", "96.1"],
                 ["AFA-DLA (Ours)", "85.14", "83.58"]],
    }, {
        "page": 6, "caption": "Ablation study on Cityscapes without using extra segmentation datasets.",
        "rows": [["Method", "mIoU (val)"], ["AFA ablation (Ours)", "97.2"]],
    }]

    async def scholar(_client, route, **_options):
        if route == "/paper/batch":
            return [{"paperId": "afa", "references": [{"paperId": "origin"}]}]
        return {"data": [paper]}

    async def read(*_args, **_kwargs):
        return "https://example.org/afa", "", tables

    async def extract(*_args, **_options):
        assert {row.score for row in state["sota"].results} == {"85.14", "83.58"}
        return {"results": []}

    monkeypatch.setattr(flow, "scholar", scholar)
    monkeypatch.setattr(flow, "_read_full_text", read)
    monkeypatch.setattr(flow.models, "_json", extract)
    state = {}
    asyncio.run(flow._search_sota(None, None, plan, seed, None, state, today=date(2024, 7, 1)))

    result = state["sota"]
    assert result.status == "found"
    assert len(result.windows) == 2
    assert {(r.model, r.split, r.score, r.unit, r.rank, r.page) for r in result.results} == {
        ("AFA-DLA", "validation", "85.14", "number", 1, 5),
        ("AFA-DLA", "test", "83.58", "number", 1, 5),
    }


def test_table_validation_rejects_split_taken_from_the_caption_instead_of_the_column():
    plan = BenchmarkPlan(name="Cityscapes", seed_title="Original paper", task="Semantic segmentation",
                         terms=["segmentation"], metrics=["mIoU"])
    row = flow.row_from({"paperId": "afa", "title": "Segmentation study", "publicationDate": "2024-01-01"})
    table = {"page": 5, "caption": "Cityscapes segmentation validation and test under the official protocol.",
             "rows": [["Method", "mIoU (val)"], ["AFA-DLA (Ours)", "85.14"]]}
    source, = flow.sota.table_sources(table, row, "https://example.org/afa")
    observation = {"paper_id": "afa", "model": "AFA-DLA", "metric": "mIoU", "split": "test",
                   "protocol": "official protocol", "protocol_quote": "the official protocol",
                   "score": "85.14", "unit": "", "direction": "higher", "source": 0, "quote": source["text"]}

    assert flow.sota.extract_verified([observation], plan, {"afa": row}, {"afa": [source]}, set()) == []


def test_sota_keeps_abstract_when_the_indexed_pdf_has_no_readable_evidence(monkeypatch):
    plan = BenchmarkPlan(name="Cityscapes", seed_title="Original paper", task="Semantic segmentation",
                         terms=["segmentation"], metrics=["mIoU"])
    row = flow.row_from({"paperId": "afa", "title": "Segmentation study", "externalIds": {"ArXiv": "2111.00770"}})

    async def read(paper, *_args):
        paper["full_text_source"] = "semantic_scholar_pdf"
        return "https://example.org/paper.pdf", "", []

    monkeypatch.setattr(flow, "_read_full_text", read)

    async def load():
        return await flow._sota_sources(row, plan, object(), asyncio.Lock())

    sources, timed_out = asyncio.run(load())
    assert not timed_out
    assert sources == [{"text": ""}]


def test_sota_reuses_recent_verified_bibliography_when_dedicated_lookup_is_empty(monkeypatch):
    plan = BenchmarkPlan(name="Benchmark X", seed_title="Original paper", task="Image segmentation",
                         terms=["segmentation"], metrics=["mIoU"])
    seed = flow.row_from({"paperId": "origin", "title": "Original paper", "publicationDate": "2016-06-01"})
    paper = flow.row_from({"paperId": "atlas", "title": "Atlas segmentation", "publicationDate": date.today().isoformat()})

    async def propose(_profile):
        return [plan]

    async def confirm(*_args):
        return seed

    async def scholar(*_args, **_options):
        return {"data": []}

    async def bibliography(_client, _plan, _seed, _profile, _cutoff, state, **_options):
        state.update(verified=[paper], edges={"atlas": ["origin"]})

    async def read(row, *_args, **_kwargs):
        assert row["id"] == "atlas"
        return "https://example.org/atlas", "", [
            {"page": 5, "caption": "Benchmark X segmentation results under the official protocol.",
             "rows": [["Method", "mIoU (test)"], ["Atlas (Ours)", "81.5"]]},
        ]

    async def extract(*_args, **_options):
        return {"results": []}

    monkeypatch.setattr(flow.settings, "cloudflare_account_id", "fixture")
    monkeypatch.setattr(flow.settings, "cloudflare_api_token", SecretStr("fixture"))
    monkeypatch.setattr(flow.catalog, "discover", lambda _, plans: asyncio.sleep(0, plans))
    monkeypatch.setattr(flow.models, "propose", propose)
    monkeypatch.setattr(flow, "seed_for", confirm)
    monkeypatch.setattr(flow, "scholar", scholar)
    monkeypatch.setattr(flow, "_group", bibliography)
    monkeypatch.setattr(flow, "_read_full_text", read)
    monkeypatch.setattr(flow.models, "_json", extract)

    result = asyncio.run(flow.benchmark_search(flow.BenchmarkSearchRequest(query="Evaluate image segmentation")))

    snapshot, = result.sota
    winner, = snapshot.results
    assert (snapshot.status, winner.model, winner.score, winner.cites_origin) == ("found", "Atlas", "81.5", True)


def test_cityscapes_test_uses_paper_linked_official_score(monkeypatch):
    import json

    from app.papers import benchmark_leaderboard as board

    today = date.today()
    plan = BenchmarkPlan(name="Cityscapes", seed_title="The Cityscapes Dataset", task="semantic segmentation",
                         terms=["segmentation"], metrics=["mIoU"])
    seed = flow.row_from({"paperId": "origin", "title": plan.seed_title, "publicationDate": "2016-06-01"})
    submission = {"name": "Atlas", "pub": "yes", "fine": "yes", "coarse": "no", "pubtitle": "Atlas paper",
                  "publink": "https://arxiv.org/abs/2312.02021", "submissionID": "4", "iouclass": "86.4"}
    details = {"name": "Atlas", "challenge": "pixel-level semantic labeling", "IoU Classes": "86.3781",
               "used Cityscapes data": "fine annotations", "used external data": "Mapillary"}
    listing = 'https://official.example/rows'
    detail = 'https://official.example/different-detail-path'
    discovered = set()

    async def discover(_query, requirement):
        url = (submission['publink'] if requirement.startswith('Publication')
               else detail if 'submission details' in requirement else listing)
        discovered.add(url)
        return [{'url': url}]

    async def fetch(client, url, **kwargs):
        assert url in discovered
        if url == listing:
            return url, json.dumps({"data": [submission]}).encode()
        if url == submission['publink']:
            return url, (f'<meta name="citation_title" content="Atlas paper">'
                         f'<meta name="citation_date" content="{today.isoformat()}">').encode()
        assert url == detail
        return url, ('<table>' + ''.join(f'<tr><td>{key}</td><td>{value}</td></tr>' for key, value in details.items())
                     + '</table>').encode()

    monkeypatch.setattr(board, 'fetch_benchmark_resource', fetch)
    monkeypatch.setattr(board.web, 'official_results', discover)
    assert board.requested(plan, {'fields': {'evaluation': 'Cityscapes test split class mIoU'}})
    assert not board.requested(plan, {'fields': {'evaluation': 'Cityscapes validation mIoU'}})
    assert not board.requested(plan, {'fields': {'evaluation': 'Cityscapes test mIoU without external data'}})
    result = asyncio.run(board.search(None, plan, seed, None, today))
    winner, = result.results
    assert (result.status, winner.model, winner.split, winner.score) == ('found', 'Atlas', 'test', '86.3781')
    assert winner.source_url == detail
    assert 'Mapillary' in winner.protocol


def test_cityscapes_leaderboard_submission_month_ranks_across_years(monkeypatch):
    import json

    from app.papers import benchmark_leaderboard as board

    plan = BenchmarkPlan(name='Cityscapes', seed_title='The Cityscapes Dataset', task='semantic segmentation',
                         terms=['segmentation'], metrics=['mIoU'])
    seed = flow.row_from({'paperId': 'origin', 'title': plan.seed_title, 'publicationDate': '2016-06-01'})
    rows = {
        '1': ('Atlas', '86.3824', 'May, 2025', 'ImageNet'),
        '2': ('Beacon', '86.3781', 'January, 2024', 'Mapillary'),
        '3': ('Cobalt', '85.2', 'April, 2026', 'ImageNet'),
        '4': ('Delta', '88.1', 'November, 2023', 'ImageNet'),
        '5': ('Echo', '91.2', 'December, 2026', 'ImageNet'),
        '6': ('Foxtrot', '90.2', '', 'ImageNet'),
    }
    listing = 'https://official.example/rows'
    discovered = set()

    async def discover(_query, requirement):
        url = listing
        if 'submission details' in requirement:
            identifier = next(key for key, (name, *_rest) in rows.items() if name in requirement)
            url = f'https://official.example/records/by-search/{identifier}'
        discovered.add(url)
        return [{'url': url}]

    async def fetch(_client, url):
        assert url in discovered
        if url == listing:
            data = [{'name': name, 'pub': 'yes', 'fine': 'yes', 'coarse': 'no', 'pubtitle': name + ' paper',
                     'publink': f'https://doi.org/10.1234/{identifier}', 'submissionID': identifier,
                     'iouclass': score} for identifier, (name, score, _, _) in rows.items()]
            return url, json.dumps({'data': data}).encode()
        identifier = url.rsplit('/', 1)[-1]
        assert identifier in rows, f'Unexpected request for publication metadata: {url}'
        name, score, submitted, external = rows[identifier]
        details = {'name': name, 'challenge': 'pixel-level semantic labeling', 'IoU Classes': score,
                   'used Cityscapes data': 'fine annotations', 'used external data': external,
                   'submission date': submitted}
        markup = ''.join(f'<tr><td>{key}</td><td>{value}</td></tr>' for key, value in details.items())
        return url, f'<table>{markup}</table>'.encode()

    monkeypatch.setattr(board, 'fetch_benchmark_resource', fetch)
    monkeypatch.setattr(board.web, 'official_results', discover)
    profile = {'query': 'Cityscapes test class mIoU using official leaderboard submission dates'}
    result = asyncio.run(board.search(None, plan, seed, None, date(2026, 11, 30),
                                      submission_dates=board.requests_submission_dates(profile)))

    assert result.status == 'found'
    assert [(row.model, row.rank, row.submission_month) for row in result.results] == [
        ('Atlas', 1, '2025-05'), ('Cobalt', 2, '2026-04'), ('Beacon', 1, '2024-01'),
    ]
    assert all(row.publication_date is None for row in result.results)


@pytest.mark.parametrize('slow_current_window', [False, True])
def test_full_range_query_ranks_the_best_wer_across_all_windows(monkeypatch, slow_current_window):
    from datetime import timedelta

    plan = BenchmarkPlan(name='HarborSpeech', seed_title='Introducing HarborSpeech', task='Speech recognition',
                         terms=['speech recognition'], metrics=['WER'])
    seed = flow.row_from({'paperId': 'origin', 'title': plan.seed_title, 'publicationDate': '2019-01-01'})
    rows = [{'paperId': name, 'title': name, 'publicationDate': (date.today() - timedelta(days=days)).isoformat()}
            for name, days in [('Latest', 30), ('Established', 400)]]
    scores = {'Latest': '8.7', 'Established': '5.4'}
    lookups = []
    lookup_counts_at_read = []

    async def propose(_profile):
        return [plan]

    async def confirm(*_args):
        return seed

    async def scholar(_client, route, *, params, body=None):
        if route == '/paper/batch':
            return []
        start, end = params['publicationDateOrYear'].split(':')
        if params['sort'] == 'publicationDate:desc':
            lookups.append((start, end))
        return {'data': [row for row in rows if start <= row['publicationDate'] <= end]}

    async def sources(row, _plan, _client, _lane):
        lookup_counts_at_read.append(len(lookups))
        if slow_current_window and row['title'] == 'Latest':
            await asyncio.sleep(2)
        table = {'caption': 'HarborSpeech speech recognition results under the official protocol.',
                 'page': 4, 'rows': [['Model', 'WER test (%)'], [row['title'] + ' (Ours)', scores[row['title']]]]}
        return flow.sota.table_sources(table, row, 'https://example.org/' + row['id']), False

    async def extract(*_args, **_kwargs):
        return {'results': []}

    async def bibliography(*_args, **_kwargs):
        return None

    monkeypatch.setattr(flow.settings, 'cloudflare_account_id', 'fixture')
    monkeypatch.setattr(flow.settings, 'cloudflare_api_token', SecretStr('fixture'))
    monkeypatch.setattr(flow.models, 'propose', propose)
    monkeypatch.setattr(flow, 'seed_for', confirm)
    monkeypatch.setattr(flow, 'scholar', scholar)
    monkeypatch.setattr(flow, '_sota_sources', sources)
    monkeypatch.setattr(flow.models, '_json', extract)
    monkeypatch.setattr(flow, '_group', bibliography)

    if slow_current_window:
        measure = flow._sota_windows

        async def shorter_budget(*args, **kwargs):
            kwargs['deadline'] = asyncio.get_running_loop().time() + 0.6
            await measure(*args, **kwargs)

        monkeypatch.setattr(flow, '_sota_windows', shorter_budget)

    monkeypatch.setattr(flow.catalog, 'discover', lambda _, plans: asyncio.sleep(0, plans))
    result = asyncio.run(flow.benchmark_search(flow.BenchmarkSearchRequest(
        query='Find the best WER across the last three years on HarborSpeech test under the official protocol.')))
    snapshot, = result.sota
    expected = [('Established', '5.4', 1), ('Latest', '8.7', 2)]
    assert [(row.model, row.score, row.rank) for row in snapshot.results] == expected
    assert not snapshot.partial
    assert len(snapshot.windows) == 3
    assert snapshot.ranking_scope == 'all_windows'
    assert len(lookups) == 3
    assert lookup_counts_at_read == [3] * (3 if slow_current_window else 2)


def test_slow_pdf_keeps_readable_paper_in_same_window(monkeypatch):
    plan = BenchmarkPlan(name='HarborSpeech', seed_title='Introducing HarborSpeech', task='Speech recognition',
                         terms=['speech recognition'], metrics=['WER'])
    seed = flow.row_from({'paperId': 'origin', 'title': plan.seed_title, 'publicationDate': '2019-01-01'})
    papers = [{'paperId': name, 'title': name, 'publicationDate': '2026-05-01'} for name in ('Readable', 'Stalled')]

    async def scholar(_client, route, *, params, body=None):
        if route == '/paper/batch':
            return []
        return {'data': papers if params['publicationDateOrYear'].endswith('2026-11-30') else []}

    async def sources(row, _plan, _client, _lane):
        if row['title'] == 'Stalled':
            await asyncio.sleep(2)
        table = {'caption': 'HarborSpeech speech recognition results under the official protocol.',
                 'page': 4, 'rows': [['Model', 'WER test (%)'], [row['title'] + ' (Ours)', '5.4']]}
        return flow.sota.table_sources(table, row, 'https://example.org/' + row['id']), False

    async def extract(*_args, **_kwargs):
        return {'results': []}

    monkeypatch.setattr(flow, 'scholar', scholar)
    monkeypatch.setattr(flow, '_sota_sources', sources)
    monkeypatch.setattr(flow.models, '_json', extract)
    snapshot = flow.sota.snapshot(plan, seed)
    snapshot.ranking_scope = 'all_windows'
    state = {'sota': snapshot}

    async def run():
        deadline = asyncio.get_running_loop().time() + 0.9
        await flow._sota_windows(None, None, plan, seed, None, state, date(2026, 11, 30), deadline=deadline)

    asyncio.run(run())
    assert set(state['sota_pending']) == {'Stalled'}
    assert [(row.model, row.score, row.rank) for row in snapshot.results] == [('Readable', '5.4', 1)]


def test_sota_sources_keep_the_metric_and_exact_score_even_outside_results_heading(monkeypatch):
    plan = BenchmarkPlan(name='CIFAR-10', seed_title='Original paper', task='Image classification',
                         terms=['adversarial'], metrics=['AutoAttack robust accuracy'])
    row = flow.row_from({'paperId': 'paper', 'title': 'WideResNet Scaling'})
    result = 'On the CIFAR-10 test set, our WideResNet-94-16 reaches 73.71% AutoAttack robust accuracy at Linf 8/255.'

    async def read(*_args, **_kwargs):
        return 'https://example.org/author-paper.pdf', ('Evaluation\nCIFAR-10 testing set protocol.\n'
                                                       '5. Conclusions\n' + result), []

    monkeypatch.setattr(flow, '_read_full_text', read)
    sources, timed_out = asyncio.run(flow._sota_sources(row, plan, None, None))
    assert not timed_out
    assert any(result in source['text'] for source in sources)


def test_official_robustbench_ranks_both_columns_without_a_scholar_seed(monkeypatch):
    from app.papers import benchmark_leaderboard as board

    rows = '''<table id="cifar10_leaderboard_Linf"><tr><th>Rank</th><th>Method</th><th>Standard accuracy</th>
        <th>AutoAttack<br>robust accuracy</th><th>Best known<br>robust accuracy</th>
        <th>AA eval. potentially unreliable</th><th>Extra data</th><th>Architecture</th><th>Venue</th></tr>
        <tr><td>1</td><td><a href="https://arxiv.org/abs/2404.09349">First paper</a></td><td>93.68%</td>
        <td>73.71%</td><td>73.71%</td><td>×</td><td>×</td><td>WideResNet-94-16</td><td>ICML</td></tr>
        <tr><td>2</td><td><a href="https://arxiv.org/abs/2406.05927">Second paper</a>
        <span>73.10% is due to APGD with BPDA.</span></td><td>93.60%</td>
        <td>75.28%</td><td>73.10%</td><td>☑</td><td>☑</td><td>MeanSparse WideResNet-94-16</td><td>arXiv</td></tr>
        <tr><td>3</td><td>No linked paper</td><td>98.00%</td><td>98.00%</td><td>98.00%</td>
        <td>×</td><td>×</td><td>Anonymous</td><td></td></tr></table>'''

    async def propose(_profile):
        pytest.fail('Named official leaderboard should not depend on model discovery')

    async def no_seed(*_args):
        return None

    async def fetch(_client, url):
        assert url == 'https://official.example/robust-leaderboard'
        return url, rows.encode()

    async def discover(query, _requirement):
        assert 'AutoAttack' in query
        return [{'url': 'https://official.example/robust-leaderboard'}]

    monkeypatch.setattr(flow.settings, 'cloudflare_account_id', 'fixture')
    monkeypatch.setattr(flow.settings, 'cloudflare_api_token', SecretStr('fixture'))
    monkeypatch.setattr(flow.models, 'propose', propose)
    monkeypatch.setattr(flow, 'seed_for', no_seed)
    monkeypatch.setattr(board, 'fetch_benchmark_resource', fetch)
    monkeypatch.setattr(board.web, 'official_results', discover)

    result = asyncio.run(flow.benchmark_search(flow.BenchmarkSearchRequest(query=(
        'Official RobustBench CIFAR-10 test leaderboard for untargeted Linf at epsilon 8/255. '
        'Find best known robust accuracy and AutoAttack robust accuracy separately.'))))
    snapshot, = result.sota
    assert snapshot.status == 'found'
    assert snapshot.ranking_scope == 'leaderboard'
    assert {(row.metric, row.paper_title, row.score, row.rank) for row in snapshot.results} == {
        ('AutoAttack robust accuracy', 'Second paper', '75.28', 1),
        ('Best known robust accuracy', 'First paper', '73.71', 1),
    }
    assert 'potentially unreliable' in snapshot.results[0].quote
    assert '73.10% is due to APGD with BPDA' in snapshot.results[0].quote


def test_explicit_leaderboard_does_not_fall_back_to_scholar_sources(monkeypatch):
    plan = BenchmarkPlan(name='Cityscapes', seed_title='Cityscapes', task='semantic segmentation',
                         terms=['segmentation'], metrics=['mIoU'])

    async def single_scope(profile):
        return [profile]

    async def propose(_profile):
        return [plan]

    async def no_official_listing(*_args, **_kwargs):
        return None

    async def unexpected(*_args, **_kwargs):
        pytest.fail('An explicit leaderboard request must not fall back to the scholarly search')

    monkeypatch.setattr(flow.settings, 'cloudflare_account_id', 'fixture')
    monkeypatch.setattr(flow.settings, 'cloudflare_api_token', SecretStr('fixture'))
    monkeypatch.setattr(flow.models, 'search_profiles', single_scope)
    monkeypatch.setattr(flow.models, 'propose', propose)
    monkeypatch.setattr(flow.catalog, 'expand_proposals', unexpected)
    monkeypatch.setattr(flow, 'seed_for', unexpected)
    monkeypatch.setattr(flow, '_search_sota', unexpected)
    monkeypatch.setattr(flow.leaderboard, 'search', no_official_listing)

    result = asyncio.run(flow.benchmark_search(flow.BenchmarkSearchRequest(
        query='Cityscapes test mIoU pixel-level semantic segmentation official leaderboard',
    )))
    snapshot, = result.sota
    assert snapshot.status == 'incomplete'
    assert snapshot.results == []


def test_cached_tables_with_unattributed_duplicate_columns_do_not_emit_scores():
    plan = BenchmarkPlan(name='GSM8K', seed_title='GSM8K benchmark', task='Arithmetic reasoning',
                         terms=['arithmetic'], metrics=['Accuracy'])
    legacy = {"page": 2, "caption": "GSM8K and MATH results under the official protocol.",
              "rows": [["Model", "Accuracy test (%)", "Accuracy test (%)"], ["StudyNet (Ours)", "80.1", "90.5"]]}

    assert flow.sota.table_sources(legacy, {"title": "StudyNet"}, "https://example.org/paper", plan=plan) == []
