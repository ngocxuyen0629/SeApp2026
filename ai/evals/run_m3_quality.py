"""Read-only, reproducible M3 quality checks with timed stages and frozen gold labels."""

import argparse
import asyncio
from collections import Counter
from datetime import date
from decimal import Decimal
import json
from pathlib import Path
import re
from time import perf_counter
from urllib.parse import urlsplit
from unicodedata import normalize

import httpx

from app.papers import benchmark_search as flow
from app.papers.benchmark_models import BenchmarkPlan


def write_report(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix('.tmp')
    partial.write_text(json.dumps(value, ensure_ascii=False, indent=2, default=str) + '\n', encoding='utf8')
    partial.replace(path)


def now(start):
    return round(perf_counter() - start, 3)


def key(value):
    return ''.join(char for char in str(value or '').casefold() if char.isalnum())


def out_of_window(tracks, cutoff):
    return sorted({track['paper_title'] for track in tracks
                   if track.get('publication_date') and date.fromisoformat(track['publication_date']) < cutoff})


def verified_baseline_tracks(tracks, groups, benchmark=None):
    identities = ('paper_title', 'model', 'metric', 'split')
    rows = []
    for group in groups:
        if benchmark and key(group['benchmark']) != key(benchmark):
            continue
        for row in group['results']:
            source = urlsplit(row.get('source_url') or '')
            if row.get('quote') and source.scheme in ('http', 'https') and source.hostname:
                rows.append(row)
    return [
        track['id'] for track in tracks
        if any(
            all(not track.get(field) or key(track[field]) == key(row.get(field)) for field in identities)
            and (not track.get('unit') or track['unit'] == row.get('unit'))
            and same_number(track, row)
            for row in rows
        )
    ]


async def live_pipeline(data, report, cutoff, timeout, tracks=(), benchmark=None):
    request = flow.BenchmarkSearchRequest(
        query=data['query'], originalIdea=data.get('originalIdea', ''),
        fields=data.get('fields', {}), fromPublicationDate=cutoff, limit=10,
    )
    stage = {"first_verified_paper": None, "first_fulltext_verified": None,
             "first_ranked_measurement": None, "first_sourced_baseline": None}
    old_verify = flow.verify
    old_send = httpx.AsyncClient.send
    old_model = flow.models.create_chat_model
    model_calls, provider_calls = Counter(), Counter()
    old_settings = (flow.settings.openalex_api_key, flow.settings.fulltext_cache_path, flow._RUN_SECONDS)

    async def send(client, request, *args, **kwargs):
        provider_calls[request.url.host] += 1
        return await old_send(client, request, *args, **kwargs)

    def model(*args, **kwargs):
        model_calls[kwargs.get('model', args[0] if args else 'default')] += 1
        return old_model(*args, **kwargs)
    old_rank = flow.sota.rank_results
    old_read_baselines = flow.baseline_vision.read_baselines
    visual_reads = Counter()
    started = perf_counter()

    def observed_baseline(plan, row):
        if stage['first_sourced_baseline'] is None and row.get('source_url') and row.get('quote'):
            stage['first_sourced_baseline'] = {
                'seconds': now(started), 'benchmark': plan.name, 'paper': row['paper_title'],
                'score': row['score'], 'source': row['source_url'],
            }

    async def read_baselines(client, plan, *args, **kwargs):
        visual_reads['documents'] += 1
        rows = await old_read_baselines(client, plan, *args, **kwargs)
        if rows:
            visual_reads['documents_with_scores'] += 1
            for row in rows:
                observed_baseline(plan, row.model_dump(mode='json'))
        return rows

    async def verify(client, plan, rows, progress, **kwargs):
        def measured(candidates, accepted, proof, excerpts):
            for candidate in candidates:
                if cutoff and not flow.baseline.date_supported(cutoff.isoformat(), candidate['publication_date']):
                    continue
                evidence = proof.get(candidate['id'], {})
                for row in evidence.get('baseline_rows', ()):
                    observed_baseline(plan, row)
            for row in accepted:
                key = row['id']
                field = (proof.get(key) or {}).get('field')
                non_abstract = field if field and field != 'abstract' else 'fulltext_excerpt' if key in excerpts else None
                seen = {'seconds': now(started), 'benchmark': plan.name, 'paper': row['title'],
                        'field': non_abstract or field}
                if stage['first_verified_paper'] is None:
                    stage['first_verified_paper'] = seen
                if non_abstract and stage['first_fulltext_verified'] is None:
                    stage['first_fulltext_verified'] = seen
            progress(candidates, accepted, proof, excerpts)

        return await old_verify(client, plan, rows, measured, **kwargs)

    def rank(values):
        ranked = old_rank(values)
        if stage["first_ranked_measurement"] is None:
            first = next((row for row in ranked if row.rank == 1 and row.quote and row.source_url), None)
            if first:
                stage["first_ranked_measurement"] = {"seconds": now(started), "paper": first.paper_title,
                                                     "split": first.split, "score": first.score,
                                                     "source": first.source_url}
        return ranked

    flow.verify = verify
    flow.baseline_vision.read_baselines = read_baselines
    flow.sota.rank_results = rank
    httpx.AsyncClient.send = send
    flow.models.create_chat_model = model
    # Disable metered full-text archive downloads for both arms.
    flow.settings.openalex_api_key = None
    flow.settings.fulltext_cache_path = None
    flow._RUN_SECONDS = timeout
    try:
        response = await flow.benchmark_search(request)
        bodies = [paper.model_dump(mode='json') for paper in response.candidates]
        by_id = {row.get('externalId', row.get('external_id')): row for row in bodies}
        verified_titles = {key(by_id.get(paper_id, {}).get('title')) for paper_id in response.verified}
        paper_hits = sorted({track['paper_title'] for track in tracks
                             if key(track['paper_title']) in verified_titles})
        papers = []
        for paper_id in response.ranked[:10]:
            paper = by_id.get(paper_id, {})
            raw = json.loads(paper.get('metadataJson') or paper.get('metadata_json') or '{}')
            papers.append({"id": paper_id, "title": paper.get('title'), "date": raw.get('publicationDate'),
                           "source": raw.get('m3FullTextSource'), "evidence": raw.get('m3Benchmarks')})
        baselines = [group.model_dump(mode='json') for group in (getattr(response, 'baselines', ()) or ())]
        scope_papers = {}
        for body in bodies:
            raw = json.loads(body.get('metadataJson') or body.get('metadata_json') or '{}')
            for annotation in raw.get('m3Benchmarks', ()):
                if scope := annotation.get('searchScope'):
                    scope_papers.setdefault((scope, annotation['benchmark']), set()).add(key(body.get('title')))
        scopes = {}
        for (scope, name), titles in scope_papers.items():
            scopes.setdefault(scope, {})[name] = sum(
                key(row['paper_title']) in titles for group in baselines if group['benchmark'] == name
                for row in group['results']
            )
        result = {**stage, "elapsed_s": now(started), "program_budget_s": timeout, "cutoff": cutoff,
                  "configured": bool(flow.settings.cloudflare_account_id and flow.settings.cloudflare_api_token),
                  "candidates": len(response.candidates), "verified": len(response.verified),
                  "ranked": len(response.ranked), "papers": papers, "reference_papers_verified": paper_hits,
                  "baseline_comparison": baselines,
                  "baseline_rows_by_scope": scopes, "visual_reads": dict(visual_reads),
                  "baseline_rows": sum(len(group['results']) for group in baselines),
                  "reference_baselines_verified": verified_baseline_tracks(tracks, baselines, benchmark),
                  "provider_requests_by_host": dict(provider_calls), "model_calls": dict(model_calls),
                  "benchmarks": [{"name": item.benchmark, "status": item.status,
                                  "results": [score.model_dump(mode='json') for score in item.results]}
                                 for item in response.sota]}
    finally:
        flow.verify = old_verify
        flow.baseline_vision.read_baselines = old_read_baselines
        flow.sota.rank_results = old_rank
        httpx.AsyncClient.send = old_send
        flow.models.create_chat_model = old_model
        flow.settings.openalex_api_key, flow.settings.fulltext_cache_path, flow._RUN_SECONDS = old_settings
    write_report(report, result)
    return result


def score_discovery(names, references, negative_names):
    def name_key(name):
        return re.sub(r"[^\w+]", "", name.casefold())

    names = names[:5]
    gold = [{name_key(name) for name in [item['name'], *item.get('aliases', [])]} for item in references]
    negative = {name_key(name) for name in negative_names}
    keys = {name_key(name) for name in names}
    return {'names': names, 'gold_found': sum(bool(keys & equivalents) for equivalents in gold),
            'gold_total': len(gold), 'negative_hits': [name for name in names if name_key(name) in negative],
            'unjudged': [name for name in names if name_key(name) not in negative
                         and not any(name_key(name) in group for group in gold)]}


async def discovery(cases, report):
    from app.papers import benchmark_catalog
    from app.papers.benchmark_models import ProposalFailure

    semaphore = asyncio.Semaphore(3)
    case_reports = []
    async with httpx.AsyncClient(timeout=5) as client:
        async def evaluate(case):
            async with semaphore:
                start = perf_counter()
                response = await flow.models.propose(case['profile'])
                proposed_s = now(start)
                status = response.value if isinstance(response, ProposalFailure) else 'ok'
                plans = response if status == 'ok' else []
                begin = perf_counter()
                augmented = await benchmark_catalog.expand_proposals(client, response, case['profile'])
                catalog_s = now(begin)
                def score(proposals):
                    return score_discovery([plan.name for plan in proposals], case['gold'], case.get('negative_names', []))

                row = {'id': case['id'], 'group': case['group'], 'proposal_status': status,
                       'old': {**score(plans), 'seconds': proposed_s},
                       'new': {**score(augmented), 'seconds': round(proposed_s + catalog_s, 3)},
                       'catalog_s': catalog_s}
                case_reports.append(row)
                write_report(report, sorted(case_reports, key=lambda item: item['id']))
                print(case['id'], row['old']['names'], '=>', row['new']['names'], flush=True)

        async with asyncio.TaskGroup() as group:
            for case in cases:
                group.create_task(evaluate(case))
    return case_reports


def canonical_model(name):
    return key(re.sub(r'\(ours\)|\bproposed\b', '', name, flags=re.I))


def split_of(label):
    scoped = re.search(r'\btest[-_ ](clean|other)\b', label, re.I)
    if scoped:
        return 'test-' + scoped[1].casefold()
    tags = {x.casefold() for x in re.findall(r'\bval(?:idation)?\b|\btest\b', label, re.I)}
    if tags and tags <= {'val', 'validation'}:
        return 'validation'
    return 'test' if tags == {'test'} else None


_VALUE = re.compile(
    r"([+-]?\d+(?:\.\d+)?)\s*%?"
    r"(?:\s*(?:\u00b1|\+/-)(?:\\pm)?\s*\d+(?:\.\d+)?"
    r"|\s*-\d+(?:\.\d+)?\s*,\s*\+\d+(?:\.\d+)?)?\s*%?"
)


def point_estimate(value):
    value = normalize('NFKC', str(value)).strip().replace('\u2212', '-')
    match = _VALUE.fullmatch(value)
    return match[1] if match else None


def same_measurement(gold, observed):
    model = canonical_model(observed['model'])
    if model not in {canonical_model(name) for name in [gold['model'], *gold.get('model_aliases', [])]}:
        return False
    if not same_number(gold, observed):
        return False
    if gold.get('split') and observed.get('split') != gold['split']:
        quote = gold.get('protocol_quote')
        if observed.get('split') or not quote or quote.casefold() not in observed.get('source_text', '').casefold():
            return False
    actual_table = re.search(r'\btable\s+\d+[a-z]?\b', str(observed.get('table') or ''), re.I)
    if gold.get('table') and (not actual_table or key(gold['table']) != key(actual_table[0])):
        return False
    if gold.get('page') and observed.get('format') not in {'html', 'markdown'} and observed.get('page') != gold['page']:
        return False
    for field in ('row', 'column'):
        if (label := gold.get(f'{field}_contains')) and key(label) not in key(observed.get(field)):
            return False
    if mode := gold.get('mode'):
        actual = str(observed.get('mode') or '').casefold()
        if mode not in flow.sota._reasoning_modes(actual) and key(mode) not in key(actual):
            return False
    return True


def same_number(gold, observed):
    actual = point_estimate(observed['score'])
    expected = point_estimate(gold['score'])
    return actual is not None and expected is not None and Decimal(expected) == Decimal(actual)


def table_cells(tables, case, kind, source_text=""):
    from app.papers.benchmark_text import benchmark_pattern

    dataset_names = [case['benchmark'], *case.get('dataset_aliases', [])]
    datasets = [benchmark_pattern(name) for name in dataset_names]
    metrics = [benchmark_pattern(name) for name in case.get('metrics', [])]
    source_text = ' '.join(source_text.split())

    def has_dataset(label):
        return any(pattern.search(label) for pattern in datasets)

    def exact_dataset(label):
        bare = re.sub(r'\s+(?:validation|val|test)$', '', label, flags=re.I)
        return any(pattern.fullmatch(bare) for pattern in datasets)

    def target_column(label):
        variant = re.compile(r'^(?:[-_][A-Za-z0-9]|\s+(?:ReaL|Pro|v\d+|variant)\b)', re.I)
        return any(not variant.match(label[match.end():])
                   for pattern in datasets for match in pattern.finditer(label))

    for table in tables:
        header, *rows = table['rows']
        caption = table.get('caption', '')
        number = re.search(r'\bTable\s+\d+[a-z]?\b', caption, re.I)

        def entry(model, column, raw, row, split_label, scope=''):
            return {'model': model.strip(), 'score': point_estimate(raw), 'raw_score': raw,
                    'split': split_of(split_label) or split_of(caption), 'format': kind,
                    'mode': f"{table.get('scope', '')} {scope} {column}",
                    'table': number[0] if number else None, 'page': table.get('page'),
                    'column': column, 'row': ' | '.join(row), 'caption': caption[:300],
                    'source_text': source_text}

        if any(row and exact_dataset(row[0]) and any(point_estimate(value) for value in row[1:]) for row in rows):
            for row in rows:
                if not row or not exact_dataset(row[0]):
                    continue
                for label, raw in zip(header[1:], row[1:]):
                    if label and point_estimate(raw) is not None:
                        model = label.rsplit(' | ', 1)[-1].strip().strip('()')
                        yield entry(model, row[0], raw, row, row[0])
            continue

        dataset_columns = {i for i, label in enumerate(header[1:], 1) if target_column(label)}
        if not dataset_columns and any(has_dataset(label) for label in header[1:]):
            continue
        metric_columns = {i for i, label in enumerate(header[1:], 1)
                          if any(pattern.search(label) for pattern in metrics)}
        if not dataset_columns and not has_dataset(caption):
            continue
        columns = dataset_columns or metric_columns or set(range(1, len(header)))
        subset_index = next((i for i, label in enumerate(header) if key(label) in {'subset', 'split'}), None)
        architecture_index = next((i for i, label in enumerate(header) if key(label) in {'arch', 'architecture'}), None)
        previous_model = ''
        for row in rows:
            if not row:
                continue
            subset = row[subset_index] if subset_index is not None and subset_index < len(row) else ''
            if row[0]:
                previous_model = row[0]
            model = row[0] or (previous_model if subset else '')
            if not model:
                continue
            if architecture_index is not None and architecture_index < len(row) and row[architecture_index]:
                model = f'{model} {row[architecture_index]}'
            for i in sorted(columns):
                if i < len(row) and point_estimate(row[i]) is not None:
                    yield entry(model, header[i], row[i], row, f'{header[i]} {subset}', subset)


async def snapshot(cases, directory, report):
    directory.mkdir(parents=True, exist_ok=True)
    rows = []
    intervals = {'arxiv.org': 3.0, 'paperswithcode.co': 1.0}
    last = {}
    async with httpx.AsyncClient(timeout=14, follow_redirects=True) as client:
        for case in cases:
            identifier = case.get('arxiv')
            urls = {'pdf': case.get('pdf_url') or (f'https://arxiv.org/pdf/{identifier}' if identifier else None),
                    'html': f'https://arxiv.org/html/{identifier}' if identifier else None,
                    'markdown': (f'https://paperswithcode.co/api/v1/research/papers/{identifier}/read'
                                 if identifier else None)}
            statuses = {}
            for kind, url in urls.items():
                if not url:
                    continue
                target = directory / f'{case["id"]}.{kind}'
                if target.is_file():
                    statuses[kind] = {'url': url, 'reused': True, 'usable': True}
                    continue
                host = urlsplit(url).hostname
                elapsed = max(0, intervals.get(host, .5) - (perf_counter() - last.get(host, 0)))
                if elapsed:
                    await asyncio.sleep(elapsed)
                start = perf_counter()
                last[host] = start
                try:
                    response = await client.get(url)
                    body = response.content
                    if kind == 'pdf':
                        valid = body.startswith(b'%PDF-')
                    elif kind == 'html':
                        valid = response.headers.get('content-type', '').startswith('text/html') and b'<article' in body
                    else:
                        valid = response.headers.get('content-type', '').startswith(('text/plain', 'text/markdown'))
                    statuses[kind] = {'url': url, 'status': response.status_code, 'seconds': now(start),
                                      'usable': response.is_success and valid}
                    if response.is_success and valid:
                        target.write_bytes(body)
                except httpx.HTTPError as error:
                    statuses[kind] = {'url': url, 'error': type(error).__name__, 'usable': False}
            row = {'id': case['id'], 'sources': statuses}
            rows.append(row)
            write_report(report, rows)
            print(case['id'], {k: v.get('status', v.get('error')) for k,v in statuses.items()}, flush=True)
    return rows


def grounded_vision_cells(plan, pages, readings, *, cells=None):
    ground = getattr(flow.vision, 'ground_table_reading', None)
    if ground is None:
        return []
    return [{**row, 'column': row['metric'], 'row': row['quote']}
            for reading in readings if (row := ground(plan, pages, reading, cells=cells))]


async def read_tables(cases, directory, report, vision_limit, *, gold_pages=False):
    rows = []
    vision_count = 0
    for case in cases:
        start = perf_counter()
        plan = BenchmarkPlan(name=case['benchmark'], seed_title='Reference benchmark',
                             task=case['task'], terms=[case['task']], metrics=case['metrics'])
        readers = {
            'pdf': lambda body: flow.read_pdf_structure(body, plan.name, plan.metrics),
            'html': flow.arxiv.read_html,
        }
        if hasattr(flow, 'markdown'):
            readers['markdown'] = lambda body: flow.markdown.read_markdown(body, plan.name)
        detail = {}
        combined = []
        pdf = None
        for kind, parse in readers.items():
            path = directory / f'{case["id"]}.{kind}'
            if not path.exists():
                continue
            begin = perf_counter()
            data = path.read_bytes()
            if kind == 'pdf':
                pdf = data
            try:
                result = parse(data)
                tables = result[1] if result else []
            except (ValueError, RuntimeError) as error:
                detail[kind] = {'error': type(error).__name__, 'seconds': now(begin)}
                continue
            cells = list(table_cells(tables, case, kind, result[0] if result else ""))
            detail[kind] = {'seconds': now(begin), 'tables': len(tables),
                            'matched': [index for index, gold in enumerate(case['gold'])
                                        if any(same_measurement(gold, item) for item in cells)]}
            combined.extend(cells)
        matched = [index for index, gold in enumerate(case['gold'])
                   if any(same_measurement(gold, item) for item in combined)]
        pages = []
        layout = []
        vision = None
        if pdf and case.get('gold_continuation_pages'):
            begin = perf_counter()
            if gold_pages:
                import pymupdf

                with pymupdf.open(stream=pdf, filetype='pdf') as document:
                    selected = [
                        {'page': number, 'text': document[number - 1].get_text(),
                         'png': document[number - 1].get_pixmap(matrix=pymupdf.Matrix(1.7, 1.7),
                                                                 alpha=False).tobytes('png')}
                        for number in case['gold_continuation_pages']
                    ]
            elif hasattr(flow.vision, 'choose_pages'):
                selected = flow.vision.choose_pages(pdf, plan)
            else:
                selected = [page] if (page := flow.vision.choose_page(pdf, plan)) else []
            pages = [page['page'] for page in selected]
            detail['selection_s'] = now(begin)
            if selected and hasattr(flow.vision, 'extract_table_rows'):
                layout = [{**row, 'format': 'pdf', 'column': row['metric'], 'row': row['quote']}
                          for row in flow.vision.extract_table_rows(plan, selected)]
            if selected and vision_count < vision_limit:
                vision_count += 1
                begin = perf_counter()
                request = case.get('reading_query') or (
                    f"Read {case['benchmark']} author measurements from the supplied pages. "
                    "Keep the full row label and split. Follow table continuations across the images."
                )
                readings = await flow.vision.read_images(plan, request, [
                    {**page, 'paper_id': case['id'], 'paper_title': case['title']} for page in selected
                ])
                extracted = []
                for reading in readings or []:
                    if not reading.get('owned') or key(reading.get('dataset')) != key(plan.name):
                        continue
                    quote = flow.sota._flat(reading.get('result_quote') or '')
                    evidence_pages = [page['page'] for page in selected
                                      if quote and quote in flow.sota._flat(page['text'])]
                    model = reading.get('model') or ''
                    variant = reading.get('variant') or ''
                    if variant and key(variant) not in key(model):
                        model = f'{model} {variant}'
                    extracted.append({'model': model, 'score': reading.get('score') or '', 'column': reading.get('metric'),
                        'split': reading.get('split'), 'mode': reading.get('protocol'), 'table': reading.get('figure'),
                        'row': quote, 'page': evidence_pages[0] if len(evidence_pages) == 1 else None})
                vision_matches = [i for i, gold in enumerate(case['gold'])
                                  if any(same_measurement(gold, item) for item in extracted)]
                grounded = grounded_vision_cells(plan, selected, readings or [], cells=layout)
                grounded_matches = [i for i, gold in enumerate(case['gold'])
                                    if any(same_measurement(gold, item) for item in grounded)]
                vision = {'seconds': now(begin), 'returned': extracted, 'matched': vision_matches,
                          'grounded': grounded, 'grounded_matched': grounded_matches,
                          'provider_output': 'ok' if readings is not None else 'error'}
        layout_matches = [i for i, gold in enumerate(case['gold'])
                          if any(same_measurement(gold, item) for item in layout)]
        row = {'id': case['id'], 'group': case['group'], 'gold_total': len(case['gold']), 'by_source': detail,
               'parsed_matched': matched, 'layout_matched': layout_matches,
               'layout_evidence': [cell for cell in layout if any(same_measurement(gold,cell) for gold in case['gold'])],
               'numeric_matches': [i for i, gold in enumerate(case['gold'])
                                   if any(same_number(gold, item) for item in
                                          [*combined, *layout, *(vision['returned'] if vision else [])])],
               'gold_pages': case.get('gold_continuation_pages', []),
               'selected_pages': pages, 'gold_page_control': gold_pages, 'vision': vision,
               'combined_matched': sorted(set(matched) | set(layout_matches)
                                          | set(vision['matched'] + vision['grounded_matched'] if vision else [])),
               'elapsed_s': now(start)}
        print(case['id'], len(row['combined_matched']), '/', len(case['gold']), 'pages', pages, flush=True)
        rows.append(row)
        write_report(report, rows)
    return rows


def _main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('pipeline', 'discovery', 'snapshot', 'tables'))
    parser.add_argument('--data', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--source-dir', type=Path)
    parser.add_argument('--vision-limit', type=int, default=4)
    parser.add_argument('--gold-pages', action='store_true', help='Diagnostic: render given pages instead of routing')
    parser.add_argument('--timeout', type=float, default=120)
    parser.add_argument('--cutoff', type=date.fromisoformat, default=date(2023, 12, 1))
    args = parser.parse_args()
    if args.mode in ('snapshot', 'tables') and not args.source_dir:
        parser.error('--source-dir is required for snapshot and tables')
    data = json.loads(args.data.read_text(encoding='utf-8-sig'))
    if args.mode == 'pipeline':
        if excluded := out_of_window(data.get('tracks', []), args.cutoff):
            parser.error('cutoff excludes reference papers: ' + ', '.join(excluded))
        result = asyncio.run(live_pipeline(data.get('request', data), args.report, args.cutoff, args.timeout,
                                           data.get('tracks', ()), data.get('benchmark')))
        print(json.dumps({k: v for k, v in result.items() if k != 'papers'}, ensure_ascii=True, default=str))
    elif args.mode == 'discovery':
        asyncio.run(discovery(data['cases'], args.report))
    elif args.mode == 'snapshot':
        asyncio.run(snapshot(data['cases'], args.source_dir, args.report))
    else:
        asyncio.run(read_tables(data['cases'], args.source_dir, args.report, args.vision_limit, gold_pages=args.gold_pages))


if __name__ == '__main__':
    _main()
