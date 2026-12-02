"""Benchmark-first retrieval for an already confirmed research profile."""

import asyncio
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from contextvars import ContextVar
from datetime import date
from difflib import SequenceMatcher
from functools import partial
from hashlib import sha256
from itertools import zip_longest
import json
import logging
from math import log1p
import re
from urllib.parse import quote
from uuid import UUID

import httpx
from langgraph.func import entrypoint, task
from langsmith import tracing_context
from pydantic import BaseModel, Field

from ..core import fulltext_cache
from ..core.config import settings
from . import benchmark_arxiv as arxiv
from . import benchmark_baseline as baseline
from . import benchmark_baseline_vision as baseline_vision
from . import benchmark_catalog as catalog
from . import benchmark_leaderboard as leaderboard
from . import benchmark_markdown as markdown
from . import benchmark_models as models
from . import benchmark_open_copies as open_copies
from . import benchmark_sota as sota
from . import benchmark_vision as vision
from .benchmark_author_evidence import read_author_evidence
from .benchmark_evidence import (
    confirms_author_test_result, has_only_generation_scores, official_test_conflicts, official_test_table_results,
    read_pdf_structure, requested_model_size_range, requests_official_test, verification_dataset, verify_evidence,
)
from .benchmark_evidence import abstract_excerpt as _abstract_excerpt
from .benchmark_evidence import abstract_metric_pattern as _abstract_metric
from .benchmark_rank import evaluation_passages, title_key
from .benchmark_sota import BenchmarkSota
from .benchmark_text import benchmark_pattern, document_read_budget, document_slot, experiment_excerpt, fetch_benchmark_resource, score_passages
from .benchmark_checkpoint import checkpoint
from . import benchmark_trace as trace
from .models import PaperMetadata
from .semanticscholar import BENCHMARK_FIELDS, SemanticScholarClient

log = logging.getLogger(__name__)
_scholar = SemanticScholarClient()
_parse_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='m3-parse')
_RUN_SECONDS = 245
_OPENALEX_READ_SECONDS = 5
_PDF_PREPARATION_SECONDS = 38
_FULL_TEXT_SHORTLIST = 32
_FULL_TEXT_BATCH = 8
_BASELINE_VISUAL_PAPERS = 4
_RECOMMENDATION_PDF_SECONDS = 15
_SLOT = asyncio.Semaphore(2)
_PDF_SLOTS = asyncio.Semaphore(12)
_SOTA_CAPTURE = ContextVar('m3_sota_pdf_capture', default=None)
_SEARCH_DEADLINE = ContextVar('m3_search_deadline', default=None)
_RETRIEVAL_PROGRESS = ContextVar('m3_retrieval_progress', default=None)
_RANKED_CATALOG = ContextVar('m3_ranked_catalog', default=False)
_SURVEY_PDF_SLOT = ContextVar('m3_survey_pdf_slot', default=None)
_SOTA_VISION_PAGES = 2
_SOTA_INITIAL_VISION_PAGES = _SOTA_VISION_PAGES - 1
_SOTA_EXTRACTION_RESERVE_SECONDS = vision.IMAGE_TIMEOUT_SECONDS + 8
_SOTA_RETRY_PAPERS = 6
_TASK_QUALIFIERS = re.compile(
    r'^(?:(?:multi[- ]step|single[- ]step|step[- ]by[- ]step|zero[- ]shot|few[- ]shot|'
    r'tool[- ]assisted|tool[- ]integrated|\d+(?:\.\d+)?\s*[bm](?:[- ]parameter)?)\s+)+', re.I,
)
_RECENT = re.compile(r'\b(?:recent|latest|gần đây|mới đây|mới nhất)\b', re.I)
_RANKING_REQUEST = re.compile(
    r'\b(?:sota|state[- ]of[- ]the[- ]art|leaderboard|top[- ]ranked|bảng xếp hạng|đứng đầu)\b', re.I,
)
_SCOPED_START_YEAR = re.compile(
    r'\b(?:since|from|in or after|từ|kể từ|(?P<exclusive>after|sau))\s+(?:the year\s+|năm\s+)?'
    r'(?P<year>[1-9]\d{3})\b(?!\s*(?:[./–—-]\s*\d|(?:to|through|until|đến|tới)\s+(?:năm\s+)?\d{4}))', re.I,
)
_DATE_EXCLUSION = re.compile(r'\b(?:exclude|excluding|omit|not|loại trừ|không lấy|không dùng)\b', re.I)
_read_sota_images = vision.read_images


class _PartialScopeSearch(Exception):
    pass


class BenchmarkChoice(BaseModel):
    plan: models.BenchmarkPlan
    query: str = Field(min_length=1, max_length=2000)
    scope: str | None = Field(default=None, min_length=1, max_length=150)
    survey: bool = False
    fields: dict | None = None


class BenchmarkSearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    fields: dict = Field(default_factory=dict)
    original_idea: str = Field(default='', max_length=8000, alias='originalIdea')
    from_publication_date: date | None = Field(default=None, alias='fromPublicationDate')
    profile_from_publication_date: date | None = Field(default=None, alias='profileFromPublicationDate')
    limit: int = Field(default=20, ge=1, le=20)
    run_id: UUID | None = Field(default=None, alias='runId')
    selection: BenchmarkChoice | None = None


class BenchmarkSearchResult(BaseModel):
    candidates: list[PaperMetadata] = Field(default_factory=list)
    verified: list[str] = Field(default_factory=list)
    ranked: list[str] = Field(default_factory=list)
    sota: list[BenchmarkSota] = Field(default_factory=list)
    baselines: list[baseline.BenchmarkBaselines] = Field(default_factory=list)


async def scholar(client, route, *, params=None, body=None):
    path = route if route.startswith('/recommendations/') else '/graph/v1' + route
    try:
        response = await _scholar.request(client, 'GET' if body is None else 'POST', path,
                                          params={'fields': BENCHMARK_FIELDS, **(params or {})}, body=body)
        response.raise_for_status()
        return response.json()
    except (httpx.HTTPError, ValueError) as error:
        log.info('M3 Semantic Scholar operation unavailable (%s)', type(error).__name__)
        return None


def row_from(raw):
    pdf_url = (raw.get('openAccessPdf') or {}).get('url')
    ids = raw.get('externalIds') or {}
    identifier = arxiv.arxiv_id(ids.get('ArXiv')) or arxiv.arxiv_id(pdf_url) or arxiv.arxiv_id(ids.get('DOI'))
    pid = raw['paperId']
    return {'id': pid, 'external_id': pid, 'title': raw['title'], 'abstract': raw.get('abstract') or '',
            'citation_count': raw.get('citationCount'), 'year': raw.get('year'), 'doi': ids.get('DOI'),
            'publication_date': raw.get('publicationDate'), 'arxiv_id': identifier,
            'pdf_urls': [pdf_url] if pdf_url and not arxiv.is_arxiv(pdf_url) else [],
            'raw': raw}


def normalize(raw):
    return [row_from(r) for r in raw if r and r.get('paperId') and r.get('title')]


def distinct(rows):
    return list(_distinct_rows(rows, set()))


def _distinct_rows(rows, identities):
    for row in rows:
        keys = {('id', row['id']), ('title', title_key(row['title']))}
        if row['doi']:
            keys.add(('doi', row['doi'].casefold()))
        if row.get('arxiv_id'):
            keys.add(('arxiv', re.sub(r'v\d+$', '', row['arxiv_id'])))
        fresh = identities.isdisjoint(keys)
        identities.update(keys)
        if fresh:
            yield row


def _origin_title_matches(title, plan):
    if title_key(title) == title_key(plan.seed_title):
        return True
    for prefixed, plain in ((title, plan.seed_title), (plan.seed_title, title)):
        prefix, separator, subtitle = prefixed.partition(':')
        if (separator and title_key(prefix) == title_key(plan.name)
                and title_key(subtitle) == title_key(plain)):
            return True
    return False


async def seed_for(client, plan, profile):
    if plan.name == models._JEVBENCH.name and plan.documentation == models._JEVBENCH.documentation:
        readme = 'https://raw.githubusercontent.com/fstandhartinger/jevbench/main/README.md'
        try:
            async with document_read_budget(5):
                source = await fetch_benchmark_resource(client, readme, max_bytes=300_000)
        except TimeoutError:
            source = None
        if source and b'JevBench' in source[1] and b'Benchmark Heaven' in source[1]:
            return {**row_from({'paperId': 'GITHUB:fstandhartinger/jevbench', 'title': models._JEVBENCH.seed_title}),
                    'documentation': plan.documentation}
        return None
    seed = None
    if identifier := models.lookup_id(plan.seed):
        raw = await scholar(client, f'/paper/{quote(identifier, safe=":")}')
        if raw and raw.get('paperId') and _origin_title_matches(raw.get('title') or '', plan):
            seed = row_from(raw)
    if seed is None and (identifier := _explicit_arxiv_id(plan.arxiv)):
        metadata = await arxiv.abstract_metadata(client, identifier)
        if _origin_title_matches(metadata.get('title', ''), plan):
            seed = _direct_arxiv_row(identifier, metadata['title'], metadata.get('publicationDate'),
                                     metadata.get('abstract', ''))
    if seed is None:
        payload = await scholar(client, '/paper/search/match', params={'query': plan.seed_title})
        matches = [r for r in normalize((payload or {}).get('data', []))
                   if title_key(r['title']) == title_key(plan.seed_title)]
        seed = max(matches, key=lambda r: r['citation_count'] or 0, default=None)
    if not seed:
        return None
    context = {'benchmark': plan.name, 'task': plan.task}
    instruction = f'Does this paper introduce original {plan.name} for the requested task {plan.task}?'
    if profile.get('survey'):
        scope = profile.get('query', '')
        context['survey_scope'] = scope
        if models.TYPED_DECISION_MODELS.search(scope) and not models.TYPED_DECISION_MODELS.search(f"{seed['title']} {seed['abstract']}"):
            trace.record(plan.name, 'origin.scope_rejected reason=decision_model_family')
            return None
        instruction += (' The paper must also establish a benchmark directly suitable for the survey scope.'
                        ' Shared words or a multiple-choice format alone do not establish suitability.'
                        ' When the user names a model family or a specific sense of a term, distinguish it from'
                        ' other kinds of decision making. Reject unrelated research scopes.')
    labels = await models.decide(client, [seed],
        instruction,
        {'introduces': 'Introduces the exact original benchmark for the requested task.',
         'other': 'A different task, later adaptation, or secondary reference.'},
        profile=context)
    return seed if labels and labels[seed['id']][0] == 'introduces' else None


def eligible(row, seed, cutoff):
    if row['id'] == seed['id'] or title_key(row['title']) == title_key(seed['title']):
        return False
    if seed['doi'] and (row['doi'] or '').casefold() == seed['doi'].casefold():
        return False
    if cutoff:
        return (row['publication_date'] or row.get('publication_floor') or f"{row['year'] or 0:04d}-01-01") >= cutoff.isoformat()
    return True


def _direct_arxiv_row(identifier, title, published=None, abstract=''):
    identifier = re.sub(r'v\d+$', '', identifier)
    floor = arxiv.submission_floor(identifier)
    row = row_from({'paperId': 'ARXIV:' + identifier, 'title': title, 'abstract': abstract,
                    'url': 'https://arxiv.org/abs/' + identifier, 'publicationDate': published,
                    'year': int(published[:4]) if published else floor.year if floor else None,
                    'externalIds': {'ArXiv': identifier, 'DOI': '10.48550/arXiv.' + identifier}})
    if floor:
        row['publication_floor'] = floor.isoformat()
    return row


def _explicit_arxiv_id(value):
    return arxiv.arxiv_id((value or '').strip().lower().removeprefix('arxiv:'))


def phrase(value):
    return '"' + re.sub(r'["*+|()~]', ' ', value).strip() + '"'


def _benchmark_names(plan):
    return ' | '.join(dict.fromkeys(phrase(value) for value in (plan.name, *plan.aliases) if title_key(value)))


async def retrieve(client, plan, seed, cutoff):
    names = _benchmark_names(plan)
    task = next((t for t in plan.terms if title_key(t) and title_key(t) != title_key(plan.name)), plan.task)
    year = date.today().year
    date_filter = {'publicationDateOrYear': f'{cutoff.isoformat()}:'} if cutoff else {}
    by_citations = {'sort': 'citationCount:desc'}
    routes = (
        ('name', '/paper/search/bulk', {'query': names, 'sort': 'publicationDate:desc', **date_filter}, 35),
        ('relevance', '/paper/search', {'query': f'{plan.name} {task}', 'limit': 45, **date_filter}, 35),
        ('citing', f"/paper/{quote(seed['external_id'], safe='')}/citations", {'limit': 1000}, 25),
        ('task', '/paper/search/bulk', {'query': phrase(task), **by_citations, **date_filter}, 26),
        ('middle', '/paper/search/bulk', {'query': names, 'year': f'{year-5}-{year-2}', **by_citations}, 18),
        ('recent', '/paper/search/bulk', {'query': names, 'year': f'{year-1}-{year}', **by_citations}, 18),
    )
    lanes = {}
    index = {}
    pattern = benchmark_pattern(plan.name)
    progress = _RETRIEVAL_PROGRESS.get()

    def publish(lane, rows):
        index.update({title_key(row['title']): row for row in rows})
        lanes[lane] = rows
        if progress and rows:
            progress(list(lanes).index(lane) + 1, rows)

    survey = _SURVEY_PDF_SLOT.get() is not None
    if _RANKED_CATALOG.get() or survey:
        rows = []
        leads = (await catalog.paper_leads(client, plan, cutoff, prefer_scored=True) if survey
                 else await catalog.paper_leads(client, plan, cutoff))
        if survey:
            leads = leads[:2]
        for identifier, title, published in leads:
            row = row_from({'paperId': 'ARXIV:' + identifier, 'title': title, 'publicationDate': published,
                            'url': 'https://arxiv.org/abs/' + identifier, 'year': int(published[:4]),
                            'externalIds': {'ArXiv': identifier, 'DOI': '10.48550/arXiv.' + identifier}})
            if eligible(row, seed, cutoff):
                rows.append({**row, 'catalog_direct': True})
        trace.record(plan.name, 'catalog.selected papers=%s', [row['arxiv_id'] for row in rows])
        publish('catalog', rows)
    elif catalog_ids := await catalog.paper_ids(client, plan, cutoff):
        batch = await scholar(client, '/paper/batch', body={'ids': catalog_ids})
        catalog_rows = [row for row in normalize(batch if isinstance(batch, list) else [])
                        if eligible(row, seed, cutoff)]
        publish('catalog', catalog_rows)
    for lane, route, params, size in routes:
        if lane == 'citing' and seed.get('documentation'):
            continue
        result = await scholar(client, route, params=params)
        raw = (result or {}).get('data') or []
        if lane == 'citing':
            raw = [r.get('citingPaper') for r in raw if r]
        rows = [r for r in normalize(raw) if eligible(r, seed, cutoff)]
        index.update({title_key(r['title']): r for r in rows})
        if lane == 'citing':
            def signal(row):
                text = f"{row['title']} {row['abstract']}".casefold()
                return (2 * bool(pattern.search(text)) + .6 * sum(t.casefold() in text for t in plan.terms)
                        + .6 * log1p(row['citation_count'] or 0))
            rows.sort(key=signal, reverse=True)
        publish(lane, rows[:size])
    return list(dict.fromkeys(title_key(r['title']) for rows in lanes.values() for r in rows)), index


async def resolve(client, index, submissions):
    suggested, wanted = {}, {}
    for model, proposals in zip(models.MODELS, submissions, strict=True):
        for entry in proposals:
            key = title_key(entry.title)
            suggested.setdefault(key, set()).add(model)
            wanted.setdefault(key, entry)
    identifiers = {key: lookup for key, entry in wanted.items() if key not in index
                   and (lookup := models.lookup_id(entry))}
    if identifiers:
        raw = await scholar(client, '/paper/batch', body={'ids': list(identifiers.values())})
        for key, found in zip(identifiers, raw or []):
            if found and found.get('paperId') and SequenceMatcher(None, key, title_key(found.get('title') or '')).ratio() >= .85:
                index[key] = row_from(found)
    unresolved = sorted((key for key in wanted if key not in index), key=lambda k: -len(suggested[k]))
    for key in unresolved[:4]:
        matches = await scholar(client, '/paper/search/match', params={'query': wanted[key].title})
        for found in normalize((matches or {}).get('data') or []):
            if SequenceMatcher(None, key, title_key(found['title'])).ratio() >= .87:
                index[key] = found
                break
    resolved = {}
    nominations = {}
    for key, sources in suggested.items():
        if key in index:
            row = index[key]
            actual = title_key(row['title'])
            resolved[actual] = row
            nominations.setdefault(actual, set()).update(sources)
    return list(resolved.values()), nominations


def _paper_evidence(row, plan, full_text, *, official_origin=None, model_sizes=None):
    proof, excerpt = None, None
    if full_text:
        url, text, tables = full_text
        if row.get('catalog_direct'):
            source_id = arxiv.arxiv_id(url) or markdown.paper_id(url)
            intro = sota._key(' '.join(text.splitlines()[:10]))
            if source_id:
                if (re.sub(r'v\d+$', '', source_id) != row['arxiv_id']
                        or f" {sota._key(row['title'])} " not in f' {intro} '):
                    return None, None
            elif (row.get('full_text_source') not in {'openalex_pdf', 'semantic_scholar_pdf'}
                  or not open_copies._matches_paper(text, row)):
                return None, None
        if experiment := experiment_excerpt(text, plan.name):
            excerpt = {'url': url, 'text': experiment}
        match = None
        measurements = []
        official_allowed = official_origin is not None and not official_test_conflicts(plan.name, text)
        if official_allowed:
            official_results = list(official_test_table_results(plan.name, plan.metrics, row['title'], tables,
                                                               official_origin, model_sizes))
            if official_results:
                match = official_results[0]
                match['official_test'] = True
                measurements = [baseline.from_official(row['title'], url, item) for item in official_results]
        elif official_origin is None:
            measurements = baseline.from_author_tables(plan, row, url, text, tables)
        if not match:
            match = verify_evidence(plan.name, plan.terms, plan.metrics, row['title'], text, tables)
        if measurements and not match:
            match = {'field': 'table', 'text': measurements[0].quote}
        if match:
            if (official_allowed and not model_sizes and not match.get('official_test')
                    and confirms_author_test_result(plan.name, plan.terms, plan.metrics, match['text'])):
                match['official_test'] = True
            proof = {**match, 'url': baseline.source_anchor(url, match.get('anchor'))}
            if measurements:
                proof['baseline_rows'] = [item.model_dump(mode='json') for item in baseline.distinct(measurements)]
    if proof is None:
        proof = verify_evidence(plan.name, plan.terms, plan.metrics, row['title'], row['abstract'], field='abstract')
    return proof, excerpt


async def _download(row, client, plan, attempted, *, prefer_pdf=False):
    if client is None:
        return None
    return await open_copies.read_document(client, row['pdf_urls'][:2], row,
                                            lambda resource: _parse_pdf(resource, plan), _parse_journal_html,
                                            attempted, indexed=True, prefer_pdf=prefer_pdf, read_seconds=7)


async def _parse_pdf(downloaded, plan):
    if downloaded:
        url, pdf = downloaded
        try:
            text, tables = await asyncio.get_running_loop().run_in_executor(
                _parse_pool, read_pdf_structure, pdf, plan.name, plan.metrics)
            if text.strip() or tables:
                if (capture := _SOTA_CAPTURE.get()) is not None:
                    capture.append((url, pdf))
                return url, text, tables
        except (RuntimeError, ValueError):
            pass
    return None


async def _read_arxiv_html(client, identifier, *, priority=False):
    download = arxiv.download(client, identifier, pdf=False, priority=True) if priority else arxiv.download(client, identifier, pdf=False)
    if html := await download:
        url, body = html
        parsed = await asyncio.get_running_loop().run_in_executor(_parse_pool, arxiv.read_html, body)
        if parsed:
            return url, *parsed
    return None


async def _parse_journal_html(body, row):
    return await asyncio.get_running_loop().run_in_executor(_parse_pool, open_copies.read_journal_html, body, row)


async def _cache_document(row, document, source_kind, *, linked=True, requested_url=None):
    url, text, tables = document
    await fulltext_cache.store_document(
        url, text, tables, source_kind=source_kind, requested_url=requested_url,
        doi=row.get("doi") if linked else None, scholar_id=row["id"] if linked else None,
    )


async def _read_openalex(row, plan, client, attempted, *, find_by_title=False, archive_urls=None, prefer_pdf=False):
    try:
        async with document_read_budget(_OPENALEX_READ_SECONDS):
            doi = row.get('doi')
            lookup = {}
            if find_by_title:
                lookup['title'] = row['title']
                if not doi and (identifier := row.get('arxiv_id')):
                    doi = '10.48550/arxiv.' + re.sub(r'v\d+$', '', identifier)
            urls = await open_copies._openalex_urls(client, doi, **lookup)
        if archive_urls is not None:
            archive_urls.extend(url for url in urls if open_copies.is_archive_pdf(url))
            urls = [url for url in urls if not open_copies.is_archive_pdf(url)]
        if urls:
            async with document_slot(_PDF_SLOTS):
                return await open_copies.read_document(client, urls[:4], row,
                                                        lambda resource: _parse_pdf(resource, plan),
                                                        _parse_journal_html, attempted, prefer_pdf=prefer_pdf,
                                                        read_seconds=7)
    except TimeoutError:
        pass
    return None


async def _read_full_text(row, plan, client, arxiv_lane):
    attempted = set()
    archive_urls = []
    linked = not row.get('arxiv_id_from_title')

    async def save(document, kind, *, requested_url=None):
        row['full_text_source'] = kind
        await _cache_document(row, document, kind, requested_url=requested_url, linked=linked)
        return document

    async def from_arxiv(identifier, *, priority=False):
        async with document_slot(arxiv_lane, arxiv_queue=True):
            download = arxiv.download(client, identifier, pdf=True, priority=True) if priority else arxiv.download(client, identifier, pdf=True)
            if pdf := await _parse_pdf(await download, plan):
                return pdf, 'arxiv_pdf', None
            html = await (_read_arxiv_html(client, identifier, priority=True) if priority
                          else _read_arxiv_html(client, identifier))
            if html:
                return html, 'arxiv_html', None
        return None

    def html_priority(result):
        document, kind, _ = result
        evidence = bool(document[2] or score_passages(document[1], plan.name, plan.metrics))
        if kind == 'arxiv_html':
            return evidence, 2 if evidence else 0
        return evidence, 3 if kind == 'semantic_scholar_html' else 1

    async def from_publisher(*, prefer_pdf=False):
        indexed = None
        has_indexed_url = any(open_copies._document_url(url) for url in row['pdf_urls'])
        if has_indexed_url:
            async with document_slot(_PDF_SLOTS):
                indexed = await (_download(row, client, plan, attempted, prefer_pdf=True) if prefer_pdf
                                 else _download(row, client, plan, attempted))
            if indexed:
                document, kind, requested_url = indexed
                indexed = document, f'semantic_scholar_{kind}', requested_url
                if kind == 'pdf' or not prefer_pdf:
                    return indexed
        redirected = None
        if not prefer_pdf and client is not None and row.get('arxiv_id'):
            redirected = await from_known_arxiv(row['arxiv_id'], False)
            if redirected and (redirected[1] == 'arxiv_pdf' or redirected[0][2]
                               or score_passages(redirected[0][1], plan.name, plan.metrics)):
                return redirected
        copy = await _read_openalex(row, plan, client, attempted, find_by_title=not has_indexed_url,
                                   archive_urls=archive_urls, prefer_pdf=prefer_pdf)
        if copy:
            document, kind, requested_url = copy
            publisher = document, f'openalex_{kind}', requested_url
            if kind == 'pdf' or not indexed:
                return publisher
            return max(indexed, publisher, key=html_priority)
        return indexed or redirected

    async def from_known_arxiv(identifier, survey):
        try:
            async with document_read_budget(8):
                return await from_arxiv(identifier, priority=survey)
        except TimeoutError:
            trace.record(plan.name, 'document.arxiv_timeout paper=%s', identifier)
            return None

    async def race(identifier, survey):
        capture = _SOTA_CAPTURE.get()

        async def read(reader, *args, **kwargs):
            local = []
            token = _SOTA_CAPTURE.set(local if capture is not None else None)
            try:
                return await reader(*args, **kwargs), local
            finally:
                _SOTA_CAPTURE.reset(token)

        tasks = [asyncio.create_task(read(from_known_arxiv, identifier, survey)),
                 asyncio.create_task(read(from_publisher, prefer_pdf=True))]
        fallbacks = []
        try:
            for completed in asyncio.as_completed(tasks):
                result, captured = await completed
                if result and result[1].endswith('_pdf'):
                    if capture is not None:
                        capture.extend(item for item in captured if item[0] == result[0][0])
                    return result
                if result:
                    fallbacks.append(result)
            return max(fallbacks, key=html_priority, default=None)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def from_archive():
        if not archive_urls:
            return None
        async with document_slot(_PDF_SLOTS):
            copy = await open_copies.read_document(client, archive_urls, row,
                                                  lambda resource: _parse_pdf(resource, plan),
                                                  _parse_journal_html, attempted)
        if copy:
            document, kind, requested_url = copy
            return await save(document, f'openalex_{kind}', requested_url=requested_url)
        return None

    identifier = row.get('arxiv_id')
    if identifier and client is not None:
        survey = linked and _SURVEY_PDF_SLOT.get() is not None
        if survey:
            cached = await fulltext_cache.lookup_document(row.get('doi'), f'https://arxiv.org/html/{identifier}')
            if cached and cached.source_kind == 'arxiv_html' and arxiv.arxiv_id(cached.source_url) == identifier:
                row['full_text_source'] = cached.source_kind
                trace.record(plan.name, 'document.cache_hit paper=%s source=arxiv_html', identifier)
                return cached.source_url, cached.text, cached.tables
        copy = await race(identifier, survey)
    else:
        copy = await from_publisher()
    if copy:
        document, kind, requested_url = copy
        trace.record(plan.name, 'document.source_selected paper=%s source=%s', row['id'], kind)
        return await save(document, kind, requested_url=requested_url)

    if client is None:
        return None
    if not row.get('arxiv_id') and (match := await arxiv.find_copy(client, row['title'])):
        identifier, abstract = match
        row['arxiv_id'] = identifier
        row['arxiv_id_from_title'] = True
        linked = False
        if not row['abstract'].strip():
            row['abstract'] = abstract
        if copy := await from_arxiv(identifier):
            return await save(copy[0], copy[1])
    return await from_archive()


async def _sota_sources(row, plan, client, arxiv_lane):
    sources = [{'text': row['abstract'][:2800]}]
    try:
        async with document_read_budget(9, allow_arxiv_queue_pause=True):
            document = await _read_full_text(row, plan, client, arxiv_lane)
    except TimeoutError:
        return sources, True
    sources[0]['text'] = row['abstract'][:2800]
    if not document:
        return sources, False
    url, text, tables = document
    sources.extend(sota_document_sources(row, plan, url, [(None, text)], tables))
    return sources, False


def sota_document_sources(row, plan, url, pages, tables):
    sources = []
    passages = []
    scoped_tables = [table for table in tables if sota.table_column_scopes(table)]
    scoped_pages = {table['page'] for table in scoped_tables}
    scoped_captions = [table['caption'] for table in scoped_tables]
    for page, text in pages:
        if page in scoped_pages:
            continue
        passages.extend({'url': url, 'page': page, 'text': passage}
                        for passage in score_passages(text, plan.name, plan.metrics)
                        if not any(caption in passage for caption in scoped_captions))
        if (excerpt := experiment_excerpt(text, plan.name)) and not any(caption in excerpt for caption in scoped_captions):
            passages.append({'url': url, 'page': page, 'text': excerpt[:4200]})
    dataset = benchmark_pattern(plan.name)
    for index, table in enumerate(tables):
        cells = sota.table_sources(table, row, url, plan=plan)
        if table.get('scope') and any(dataset.search(str(cell['column'])) for cell in cells):
            sources.extend(cell for cell in cells if dataset.search(str(cell['column'])))
        elif index < 4:
            sources.extend(cells)
        else:
            sources.extend(cell for cell in cells if sota.author_table_score(cell, plan))
    return [*passages[:30], *sources]


async def extract_sota_observations(plan, papers, sources, citing_ids, *, origin, query):
    output = await models._json(sota.EXTRACT_PROMPT, {
        'benchmark': plan.name, 'aliases': plan.aliases, 'task': plan.task, 'origin': origin,
        'request': query,
        'papers': {pid: {'title': row['title'], 'sources': [s['text'] for s in sources[pid]]}
                   for pid, row in papers.items()},
    }, model=models.MODELS[1], tokens=3500, stage='extract_sota_observations')
    items = output.get('results')
    return sota.extract_verified(items, plan, papers, sources, citing_ids) if isinstance(items, list) else None


async def _read_sota_sources(row, plan, client, arxiv_lane, capture_pdf):
    if not capture_pdf:
        sources, timed_out = await _sota_sources(row, plan, client, arxiv_lane)
        return sources, timed_out, None
    captured = []
    token = _SOTA_CAPTURE.set(captured)
    try:
        sources, timed_out = await _sota_sources(row, plan, client, arxiv_lane)
    finally:
        _SOTA_CAPTURE.reset(token)
    if captured:
        return sources, timed_out, captured[-1]
    if row.get('arxiv_id') and row.get('full_text_source') in {'arxiv_html', 'paperswithcode_markdown'}:
        source = next((item['url'] for item in sources if item.get('url')), None)
        if source:
            return sources, timed_out, (source, None)
    return sources, timed_out, None


async def _image_evidence(rows, inputs, measured, plan, state, citing_ids, pdf_client, *, deadline=None):
    pages = []
    documents = {}
    query = state.get('sota_query', '')
    by_id = {row['id']: row for row in rows}
    evidence = {row['id']: sources for row, (sources, _, _) in zip(rows, inputs)}
    proven_titles = {title_key(item.paper_title) for item in measured if item.split == 'test'}
    for row, (_, _, document) in zip(rows, inputs):
        if not document or title_key(row['title']) in proven_titles:
            continue
        url, pdf = document
        if pdf is None:
            downloaded = await arxiv.download(pdf_client, row['arxiv_id'], pdf=True)
            if not downloaded:
                continue
            url, pdf = downloaded
        try:
            selected = await asyncio.get_running_loop().run_in_executor(_parse_pool, vision.choose_pages, pdf, plan, query)
        except (RuntimeError, ValueError):
            continue
        if selected:
            documents[row['id']] = (url, pdf, [page['page'] for page in selected])
        pages.extend({**page, 'paper_id': row['id'], 'paper_title': row['title'], 'url': url}
                     for page in selected)
    if not pages:
        return []
    paper_pages = {page['paper_id']: page for page in pages}
    state['sota_visual_pages'] = state.get('sota_visual_pages', 0) + len(paper_pages)
    state.setdefault('sota_visual_examined', set()).update(paper_pages)
    artifact_evidence = await asyncio.gather(*(
        read_author_evidence(pdf_client, page.get('repositories', []), plan.name) for page in paper_pages.values()
    ))
    artifacts_by_paper = dict(zip(paper_pages, artifact_evidence, strict=True))
    for page in pages:
        page.update(artifacts_by_paper[page['paper_id']])
    readings = await _read_sota_images(plan, query, pages)
    result = state['sota']
    if readings is None:
        result.partial = True
    ranked, provisional = vision.verified_and_provisional(
        readings or (), plan, pages, by_id, evidence, citing_ids, query=query,
    )
    result.visual_observations.extend(item for item in provisional if item not in result.visual_observations)
    loop = asyncio.get_running_loop()
    if readings is None or deadline is None or deadline - loop.time() < 15:
        return ranked
    resolved = {item.paper_title for item in (*ranked, *provisional)}
    alternate = []
    try:
        async with asyncio.timeout_at(deadline - 1):
            for paper_id, (url, pdf, previous) in documents.items():
                title = by_id[paper_id]['title']
                if title in resolved:
                    continue
                try:
                    selected = await loop.run_in_executor(
                        _parse_pool, lambda: vision.choose_pages(pdf, plan, query, exclude=previous)
                    )
                except (RuntimeError, ValueError):
                    continue
                alternate.extend({**page, 'paper_id': paper_id, 'paper_title': title, 'url': url,
                                  **artifacts_by_paper[paper_id]} for page in selected)
            if alternate:
                retry = await _read_sota_images(plan, query, alternate)
                if retry is None:
                    result.partial = True
                    return ranked
                extra, provisional = vision.verified_and_provisional(
                    retry, plan, alternate, by_id, evidence, citing_ids, query=query
                )
                ranked.extend(extra)
                result.visual_observations.extend(item for item in provisional if item not in result.visual_observations)
    except TimeoutError:
        result.partial = True
    return ranked


def _sota_plan(plan, seed):
    if (dataset := re.match(r'^(?:The )?(.{2,80}?) Dataset\b', seed['title'], re.I)):
        name = dataset[1]
        if title_key(name) != title_key(plan.name) and benchmark_pattern(name).search(plan.name):
            return plan.model_copy(update={'name': name, 'aliases': [plan.name, *plan.aliases]})
    return plan


async def _search_sota(client, pdf_client, plan, seed, cutoff, state, *, today=None):
    result = state.setdefault('sota', sota.snapshot(plan, seed))
    try:
        async with asyncio.timeout(105) as budget:
            await _sota_windows(client, pdf_client, _sota_plan(plan, seed), seed, cutoff, state, today or date.today(),
                                deadline=budget.when())
    except TimeoutError:
        result.partial = True
        log.info('M3 benchmark leaders reached the time budget')


async def _recover_sota(client, pdf_client, plan, seed, cutoff, state):
    result = state['sota']
    pending = state.get('sota_pending', {})
    visual_candidates = state.get('sota_visual_candidates', [])
    if not pending and not state.get('verified') and not visual_candidates:
        return
    try:
        async with asyncio.timeout(48) as budget:
            plan = _sota_plan(plan, seed)
            state['sota_visual_limit'] = _SOTA_VISION_PAGES
            state.pop('sota_visual_targets', None)
            if result.ranking_scope == 'all_windows' and state.get('sota_visual_pages', 0) < _SOTA_VISION_PAGES:
                analyzed = state.get('sota_visual_examined', set())
                verified_titles = {title_key(row.paper_title) for row in result.results if row.split == 'test'}
                bibliography = state.get('verified', [])
                bibliography_titles = {title_key(row['title']) for row in bibliography}
                candidates = distinct(visual_candidates + bibliography)
                candidates = [row for row in candidates if row['id'] not in analyzed
                              and title_key(row['title']) not in verified_titles and eligible(row, seed, cutoff)
                              and (day := sota.published(row)) and any(window.start <= day <= window.end
                                                                      for window in result.windows)
                              and _sota_visual_priority(row)[0]]
                if candidates:
                    selected = max(candidates, key=lambda row: (
                        bool(row.get('sota_task_match') and title_key(row['title']) in bibliography_titles),
                        _sota_visual_priority(row),
                    ))
                    await _measure_sota_window([selected], plan, seed, pdf_client, asyncio.Lock(), state,
                                               state.setdefault('sota_examined', set()),
                                               state.setdefault('sota_citations', set()), True, budget.when())
            if pending:
                await _retry_sota_papers(pdf_client, plan, seed, state, budget.when())
            if state.get('verified') and (result.status != 'found' or (
                    result.ranking_scope == 'all_windows' and (result.partial or pending))):
                await _sota_windows(client, pdf_client, plan, seed, cutoff, state, date.today(),
                                    from_bibliography=True, deadline=budget.when())
    except TimeoutError:
        result.partial = True
    finally:
        if pending:
            result.partial = True
        if result.status != 'found':
            result.status = 'incomplete' if result.partial or result.visual_observations else 'not_found'


async def _retry_sota_papers(client, plan, seed, state, deadline):
    result = state['sota']
    all_windows = result.ranking_scope == 'all_windows'
    examined = state.setdefault('sota_examined', set())
    citing_ids = state.setdefault('sota_citations', set())
    arxiv_lane = asyncio.Lock()
    remaining = _SOTA_RETRY_PAPERS
    rows = sorted(state['sota_pending'].values(), key=lambda row: (
        bool(row['arxiv_id'] or row['pdf_urls'] or row['doi']), row['citation_count'] or 0,
    ), reverse=True)
    for window in [None] if all_windows else result.windows:
        before = result.results
        first_date = max((score.publication_date for score in before if score.publication_date), default=date.min)
        if window and first_date > window.end:
            break
        selected = [row for row in rows if not window or (
            (day := sota.published(row)) and window.start <= day <= window.end
        )][:remaining]
        if not selected:
            continue
        same_window = window is not None and window.start <= first_date <= window.end
        try:
            await _measure_sota_window(selected, plan, seed, client, arxiv_lane, state, examined, citing_ids,
                                       all_windows or same_window, deadline)
        finally:
            examined.update(row['id'] for row in selected)
        remaining -= len(selected)
        if not remaining or (not all_windows and (same_window or result.results is not before)):
            break


async def _sota_window_shortlist(client, plan, seed, window):
    date_range = f'{window.start}:{window.end}'
    terms = [term.strip() for term in (plan.sota_terms or plan.terms) if title_key(term)]
    names = [benchmark_pattern(name) for name in (plan.name, *plan.aliases) if title_key(name)]
    broad = []
    for term in terms:
        task = term
        for name in names:
            task = name.sub(' ', task)
        task = _TASK_QUALIFIERS.sub('', ' '.join(task.split()).strip(' -,'))
        if len(task.split()) >= 2:
            broad.append(task)
    # The benchmark-name lane already covers specific mentions. Keep the task query short and reusable across years.
    anchors = list(dict.fromkeys(term.casefold() for term in broad))
    task_query = ' | '.join(phrase(term) for term in (anchors or terms)[:2]) or phrase(plan.task)
    name, task = await asyncio.gather(
        scholar(client, '/paper/search/bulk', params={
            'query': _benchmark_names(plan), 'sort': 'publicationDate:desc', 'publicationDateOrYear': date_range,
        }),
        scholar(client, '/paper/search/bulk', params={
            'query': task_query, 'sort': 'citationCount:desc', 'publicationDateOrYear': date_range,
        }),
    )
    name_rows = normalize((name or {}).get('data') or [])
    task_rows = distinct(
        row for row in normalize((task or {}).get('data') or [])
        if (day := sota.published(row)) and window.start <= day <= window.end and eligible(row, seed, None)
    )[:3]
    for row in task_rows:
        row['sota_task_match'] = True
    pool = distinct(task_rows + [row for row in name_rows if eligible(row, seed, None)])
    rows = sota.candidates(pool, plan, window, set(), task_ids={row['id'] for row in task_rows})
    return rows, name is None or task is None


def _sota_visual_priority(row):
    return (bool(row['arxiv_id'] or row['pdf_urls'] or row['doi']), bool(row.get('sota_task_match')),
            row['citation_count'] or 0)


async def _sota_check_references(client, seed, rows, result, citing_ids):
    ids = list(dict.fromkeys(row['id'] for row in rows))
    if not ids:
        return
    batch = await scholar(client, '/paper/batch', params={'fields': 'references.paperId'}, body={'ids': ids})
    if not isinstance(batch, list):
        result.partial = True
        return
    citing_ids.update(paper['paperId'] for paper in batch if paper and paper.get('paperId') in ids
                      and any(ref and ref.get('paperId') == seed['id'] for ref in paper.get('references') or []))


async def _sota_windows(client, pdf_client, plan, seed, cutoff, state, today, *, from_bibliography=False, deadline=None):
    result = state['sota']
    all_windows = result.ranking_scope == 'all_windows'
    start_date = max(filter(None, (cutoff, sota.published(seed))), default=None)
    periods = list(sota.windows(today, start_date))
    if not periods:
        result.status = 'not_found'
        return
    examined = state.setdefault('sota_examined', set())
    citing_ids = state.setdefault('sota_citations', set())
    if from_bibliography:
        citing_ids.update(pid for pid, edges in state.get('edges', {}).items() if seed['id'] in edges)
    shortlists = []
    if all_windows and not from_bibliography:
        for offset in range(0, len(periods), 2):
            batch = periods[offset:offset + 2]
            shortlists.extend(await asyncio.gather(*(_sota_window_shortlist(client, plan, seed, period) for period in batch)))
            result.windows.extend(window for window in batch if window not in result.windows)
        candidates = [row for rows, _ in shortlists for row in rows]
        await _sota_check_references(client, seed, candidates, result, citing_ids)
        # Spend the page budget across the full date range, including influential older papers.
        ranked = sorted(distinct(candidates), key=_sota_visual_priority, reverse=True)
        state['sota_visual_candidates'] = distinct(ranked[:_SOTA_VISION_PAGES]
                                                   + [row for row in ranked if row.get('sota_task_match')])
        state['sota_visual_targets'] = [row['id'] for row in ranked[:_SOTA_INITIAL_VISION_PAGES]]

    arxiv_lane = asyncio.Lock()
    clock = asyncio.get_running_loop().time
    for index, window in enumerate(periods):
        if window not in result.windows:
            result.windows.append(window)
        if from_bibliography:
            candidates = distinct(row for row in state['verified']
                                  if row['id'] not in examined and eligible(row, seed, None))
            rows = sota.candidates(candidates, plan, window, citing_ids)[:6]
        else:
            rows, partial = shortlists[index] if all_windows else await _sota_window_shortlist(client, plan, seed, window)
            result.partial |= partial
            rows = [row for row in rows if row['id'] not in examined]
            if not all_windows:
                await _sota_check_references(client, seed, rows, result, citing_ids)
        if not rows:
            continue
        if index == len(periods) - 1 and (targets := state.get('sota_visual_targets')) is not None:
            state['sota_visual_targets'] = list(dict.fromkeys([*targets, *(row['id'] for row in rows)]))
        window_deadline = deadline
        if all_windows and deadline is not None:
            now = clock()
            window_deadline = now + max(0, deadline - now) / (len(periods) - index)
        try:
            async with asyncio.timeout_at(window_deadline):
                await _measure_sota_window(rows, plan, seed, pdf_client, arxiv_lane, state, examined, citing_ids,
                                           all_windows, window_deadline)
        except TimeoutError:
            result.partial = True
        if result.status == 'found' and not all_windows:
            return
    if not result.results:
        result.status = 'incomplete' if result.partial or result.visual_observations or state.get('sota_pending') else 'not_found'


async def _collect_sota_sources(rows, plan, client, arxiv_lane, visual_remaining, deadline, *, visual_targets=None):
    completed = {}

    async def collect(row, capture):
        completed[row['id']] = await _read_sota_sources(row, plan, client, arxiv_lane, capture)

    if deadline is not None:
        remaining = max(0, deadline - asyncio.get_running_loop().time())
        deadline -= min(remaining / 2, _SOTA_EXTRACTION_RESERVE_SECONDS)
    try:
        async with asyncio.timeout_at(deadline), asyncio.TaskGroup() as group:
            row_ids = {row['id'] for row in rows}
            capture = [row['id'] for row in rows] if visual_targets is None else [
                pid for pid in visual_targets if pid in row_ids
            ]
            capture_ids = set(capture[:visual_remaining])
            for row in rows:
                group.create_task(collect(row, row['id'] in capture_ids))
    except TimeoutError:
        log.info('M3 kept %d/%d SOTA papers read before the document budget', len(completed), len(rows))
    return [completed.get(row['id'], ([{'text': row['abstract'][:2800]}], True, None)) for row in rows]


async def _measure_sota_window(rows, plan, seed, pdf_client, arxiv_lane, state, examined, citing_ids,
                               all_windows, deadline):
    result = state['sota']
    accepted = list(result.results) if all_windows else []
    visual_limit = state.get('sota_visual_limit', _SOTA_INITIAL_VISION_PAGES if all_windows else _SOTA_VISION_PAGES)
    visual_remaining = max(0, visual_limit - state.get('sota_visual_pages', 0))
    inputs = await _collect_sota_sources(rows, plan, pdf_client, arxiv_lane, visual_remaining, deadline,
                                         visual_targets=state.get('sota_visual_targets'))
    pending = state.setdefault('sota_pending', {})
    for row, (sources, timed_out, _) in zip(rows, inputs):
        if timed_out or (pdf_client is not None and (row['arxiv_id'] or row['pdf_urls'] or row['doi'])
                         and not any(source.get('url') for source in sources)):
            pending[row['id']] = row
        else:
            pending.pop(row['id'], None)
    sources_by_id = {row['id']: sources for row, (sources, _, _) in zip(rows, inputs)}
    readable = {row['id'] for row, (_, timed_out, _) in zip(rows, inputs) if not timed_out}
    batches = [rows[index:index + 3] for index in range(0, len(rows), 3)]

    async def extract(batch):
        papers = {row['id']: row for row in batch if any(s['text'] for s in sources_by_id[row['id']])}
        if not papers:
            return []
        observations = await extract_sota_observations(
            plan, papers, sources_by_id, citing_ids, origin=seed['title'], query=state.get('sota_query', ''),
        )
        if observations is None:
            result.partial = True
            return []
        examined.update(readable & papers.keys())
        return observations

    def publish(observations):
        if 'baseline_observations' in state and not state.get('baseline_official'):
            baseline.publish_observations(state['baseline_observations'], observations, state.get('baseline_cutoff'))
        ranked = sota.rank_results(accepted + observations)
        if any(row.rank == 1 for row in ranked):
            result.results = ranked
            result.status = 'found'

    observations = sota.table_observations(plan, rows, sources_by_id, citing_ids)
    if observations:
        publish(observations)
    measured = {sota.measurement_key(row) for row in observations}

    async def extract_and_publish(batch):
        measurements = await extract(batch)
        observations.extend(row for row in measurements if sota.measurement_key(row) not in measured)
        publish(observations)

    async def image_and_publish():
        observations.extend(await _image_evidence(rows, inputs, observations, plan, state, citing_ids, pdf_client,
                                                  deadline=deadline))
        publish(observations)

    async with asyncio.TaskGroup() as group:
        for batch in batches:
            group.create_task(extract_and_publish(batch))
        if any(document for _, _, document in inputs):
            group.create_task(image_and_publish())


async def _collect_pdf_evidence(rows, plan, client, seconds, *, progress=None, official_origin=None, model_sizes=None,
                                on_document=None):
    completed = {}
    arxiv_lane = asyncio.Lock()
    evidence_for = (_paper_evidence if official_origin is None
                    else partial(_paper_evidence, official_origin=official_origin, model_sizes=model_sizes))

    def save(row, evidence):
        completed[row['id']] = evidence
        if progress:
            progress(row['id'], evidence)

    async def read(row):
        original_abstract = row['abstract']
        identifier = row.get('arxiv_id') or row['id']
        trace.record(plan.name, 'document.start paper=%s', identifier)
        captured = []
        token = _SOTA_CAPTURE.set(captured) if on_document else None
        try:
            full_text = await _read_full_text(row, plan, client, arxiv_lane)
        except asyncio.CancelledError:
            row['full_text_timed_out'] = True
            trace.record(plan.name, 'document.cancelled paper=%s', identifier)
            if row['abstract'] != original_abstract:
                save(row, evidence_for(row, plan, None))
            raise
        finally:
            if token is not None:
                _SOTA_CAPTURE.reset(token)
        if full_text or row['abstract'] != original_abstract:
            evidence = await asyncio.get_running_loop().run_in_executor(_parse_pool, evidence_for, row, plan, full_text)
            save(row, evidence)
            trace.record(plan.name, 'document.result paper=%s source=%s scores=%d', identifier,
                         row.get('full_text_source'), len((evidence[0] or {}).get('baseline_rows', ())))
            if on_document and full_text and not (
                _SURVEY_PDF_SLOT.get() is not None and (evidence[0] or {}).get('baseline_rows')
            ):
                on_document(row, full_text, captured[-1] if captured else None)
        else:
            trace.record(plan.name, 'document.unavailable paper=%s', identifier)

    try:
        with arxiv.fulltext_batch_budget(seconds):
            async with asyncio.timeout(seconds), asyncio.TaskGroup() as group:
                for row in rows:
                    if row['pdf_urls'] or client is not None:
                        group.create_task(read(row))
    except TimeoutError:
        trace.record(plan.name, 'document.batch_timeout seconds=%.1f requested=%d completed=%d',
                     seconds, len(rows), len(completed))
    return completed


async def _retry_survey_document(plan, client, state):
    proof = state.get('proof', {})
    if state.get('baseline_visual_rows') or any(item.get('baseline_rows') for item in proof.values()):
        return
    dataset = benchmark_pattern(plan.name, literal=True)
    options = [row for row in state.get('candidates', ()) if row.get('arxiv_id') and not row.get('full_text_source')
               and (row.get('full_text_timed_out') or row.get('full_text_deferred')) and dataset.search(row['abstract'])
               and baseline.date_supported(state.get('baseline_cutoff'), row['publication_date'])]
    if not options:
        return
    row = max(options, key=lambda item: (bool(score_passages(item['abstract'], plan.name, plan.metrics)),
                                        item['citation_count'] or 0))
    trace.record(plan.name, 'document.retry paper=%s reason=%s', row['arxiv_id'],
                 'batch_timeout' if row.get('full_text_timed_out') else 'not_shortlisted')
    evidence = await _collect_pdf_evidence([row], plan, client, 90)
    found, _ = evidence.get(row['id'], (None, None))
    if found and found.get('baseline_rows'):
        proof[row['id']] = found
        state['verified'] = distinct([*state['verified'], row])


def _screen(plan, rows, evidence_by_id):
    dataset = verification_dataset(plan.name)
    abstract_metric = _abstract_metric(plan.metrics)
    proof, excerpts = {}, {}
    screened, uncertain, accepted = [], [], set()

    for row in rows:
        key = row['id']
        evidence, excerpt = evidence_by_id[key]
        if excerpt:
            excerpts[key] = excerpt
        if evidence:
            proof[key] = evidence
            if evidence.get('official_test') or ((not excerpt or evidence['field'] != 'abstract')
                    and confirms_author_test_result(plan.name, plan.terms, plan.metrics, evidence['text'])):
                accepted.add(key)
                screened.append(row)
                continue
        if evidence or excerpt or dataset.search(row['abstract']):
            screened.append(row)
            text = _abstract_excerpt(row['abstract'], dataset, abstract_metric, 950)
            passages = list(dict.fromkeys(
                item['text'] for item in (evidence, excerpt) if item and item.get('field') != 'abstract'
            ))
            if passages:
                text += '\nExperiments evidence:\n' + '\n'.join(passages)[:1340]
            uncertain.append({**row, 'excerpt': text})
        elif not row['abstract'].strip() and not row.get('full_text_source') and dataset.search(row['title']):
            screened.append(row)
    return screened, uncertain, accepted, proof, excerpts


def _admit_fulltext(rows, limit, seconds):
    paced_starts = arxiv.fulltext_starts_before(seconds)
    admitted, deferred = [], []
    for row in rows:
        direct = any(open_copies._document_url(url) for url in row['pdf_urls'])
        paced = bool(row.get('arxiv_id')) and not direct
        if seconds <= 0 or len(admitted) >= limit or (paced and paced_starts <= 0):
            deferred.append(row)
            continue
        admitted.append(row)
        if paced:
            paced_starts -= 1
    return admitted, deferred


async def verify(client, plan, rows, progress, *, pdf_client=None, pdf_seconds=None,
                 pdf_limit=_FULL_TEXT_SHORTLIST, official_origin=None, model_sizes=None, on_document=None):
    evidence = {r['id']: _paper_evidence(r, plan, None) for r in rows}
    screened, uncertain, accepted, proof, excerpts = _screen(plan, rows, evidence)
    judged = set()
    confirmed = set()
    completed_documents = set()
    full_text_ready = asyncio.Event()

    def update():
        verified = [r for r in rows if r['id'] in accepted or r['id'] in confirmed]
        if official_origin is not None:
            verified = [r for r in verified if proof.get(r['id'], {}).get('official_test')]
        progress(screened, verified, proof, excerpts)

    def publish_document(key, document_evidence):
        nonlocal screened, uncertain, accepted, proof, excerpts
        evidence[key] = document_evidence
        completed_documents.add(key)
        screened, uncertain, accepted, proof, excerpts = _screen(plan, rows, evidence)
        update()
        if key in excerpts and key not in accepted:
            full_text_ready.set()

    update()
    # Read papers with stronger lookup or abstract signals first within the full-text budget.
    priority = sorted(rows, key=lambda row: (row['id'] in accepted, row['id'] not in proof,
                      row['id'] not in excerpts, not (row['arxiv_id'] or row['pdf_urls'] or row['doi'])))
    read_seconds = pdf_seconds if pdf_seconds is not None else _PDF_PREPARATION_SECONDS
    if (deadline := _SEARCH_DEADLINE.get()) is not None:
        remaining = max(0, deadline - asyncio.get_running_loop().time())
        read_seconds = min(read_seconds, remaining - min(10, remaining / 4))
    instruction = (f'Confirm an author-run evaluation on the original {plan.name} for {plan.task}. '
                   'Tie the reported result or described evaluation protocol to the exact dataset, task and split. '
                   'A dataset name, standard sample count or generic test language does not establish that link. '
                   'Exclude training-only use, cited scores, variants or subsets of the requested test split, '
                   'and scores for a different task or metric. For classification, generating images and '
                   'evaluating them with a classifier is not image classification. Use other when the link is unclear.')
    criteria = {'reports_results': 'The authors ran the required test on the exact original dataset.',
                'other': 'The supplied excerpts do not confirm the required evaluation.'}

    async def judge(batch):
        labels = await models.decide(client, batch, instruction, criteria)
        if labels is None:
            return False
        judged.update(row['id'] for row in batch)
        confirmed.update(
            row['id'] for row in batch
            if labels.get(row['id'], (None, None))[0] == 'reports_results'
            and not has_only_generation_scores(plan.task, row['excerpt'])
        )
        update()
        return True

    selected, skipped = _admit_fulltext(priority, pdf_limit, read_seconds)

    async def prepare_full_text():
        await _collect_pdf_evidence(selected, plan, pdf_client, read_seconds,
                                    progress=publish_document, official_origin=official_origin, model_sizes=model_sizes,
                                    on_document=on_document)
        full_text_ready.set()

    for row in skipped:
        row['full_text_deferred'] = True
    trace.record(plan.name, 'document.shortlist selected=%s skipped=%s',
                 [row.get('arxiv_id') or row['id'] for row in selected],
                 [row.get('arxiv_id') or row['id'] for row in skipped])

    async def judge_early():
        await full_text_ready.wait()
        batch = [row for row in uncertain if row['id'] in completed_documents and row['id'] in excerpts][:16]
        if batch:
            await judge(batch)

    if selected:
        if official_origin is not None:
            await prepare_full_text()
        else:
            async with asyncio.TaskGroup() as work:
                work.create_task(prepare_full_text())
                work.create_task(judge_early())

    if official_origin is not None:
        return

    pending = [row for row in uncertain if row['id'] not in judged]
    for i in range(0, len(pending), 16):
        if not await judge(pending[i:i+16]):
            break


async def references(client, rows):
    rows = [row for row in rows if not row.get('catalog_direct')]
    edges = {}
    for start in range(0, len(rows), 48):
        batch = rows[start:start+48]
        raw = await scholar(client, '/paper/batch', params={'fields': 'references.paperId'},
                            body={'ids': [r['id'] for r in batch]})
        for paper in raw or []:
            if paper and paper.get('paperId'):
                edges[paper['paperId']] = [ref['paperId'] for ref in paper.get('references') or [] if ref.get('paperId')]
    return edges


async def get_recommendations(client, plan, seed, order, pool, cutoff):
    order = [row for row in order if not row.get('catalog_direct')]
    if len(order) < 20:
        return []
    pid = quote(seed['id'], safe='')
    queries = [
        (f'/recommendations/v1/papers/forpaper/{pid}', {'from': 'all-cs'}, None),
        (f'/recommendations/v1/papers/forpaper/{pid}', {'from': 'recent'}, None),
        ('/recommendations/v1/papers/', {}, {'positivePaperIds': [seed['id'], *[row['id'] for row in order[:3]]], 'negativePaperIds': []}),
    ]
    pattern = benchmark_pattern(plan.name)
    seen_ids = {r['id'] for r in pool}
    seen_titles = {title_key(r['title']) for r in pool}
    candidates, positions = {}, Counter()
    for path, params, body in queries:
        raw = await scholar(client, path, params={'limit': 300, **params}, body=body)
        for i, row in enumerate(normalize((raw or {}).get('recommendedPapers') or []), 1):
            title = title_key(row['title'])
            if title not in seen_titles and row['id'] not in seen_ids and eligible(row, seed, cutoff):
                candidates.setdefault(title, row)
                positions[title] += 12 / (20 + i)

    def score(pair):
        key, row = pair
        text = (row['title'] + ' ' + row['abstract']).casefold()
        hit = pattern.search(text)
        window = text[max(0, hit.start()-115):hit.end()+200] if hit else ''
        tests = len(re.findall(r'\btest\b|accuracy|performance|outperform|compared|error|correlation', window))
        return (positions[key] + 1.4 * bool(hit) + .12 * log1p(row['citation_count'] or 0)
                + .22 * sum(t.casefold() in text for t in plan.terms) + .22 * min(4, tests))

    return distinct(row for _, row in sorted(candidates.items(), key=score, reverse=True))[:36]


async def review_rank(client, plan, rows, proof, excerpts, checks):
    dataset = verification_dataset(plan.name)
    metric = _abstract_metric(plan.metrics)
    samples = [{**r, 'excerpt': '\n'.join(evaluation_passages(r, proof, excerpts, plan.name))[:1000]
                 + '\nAbstract:\n' + _abstract_excerpt(r['abstract'], dataset, metric, 420)} for r in rows]
    grades, contribution = {}, {}
    instruction = (f'Does this include an author-run result on original {plan.name}, task {plan.task}? '
                   'Keep the metric tied to the correct dataset or table column. ' + ' '.join(checks)[:420])
    for i in range(0, len(samples), 8):
        labels = await models.decide(client, samples[i:i+8], instruction, models._RESULT, secondary=plan.task)
        if labels is None:
            break
        grades.update({key: verdict for key, (verdict, _) in labels.items() if verdict in models._RESULT})
        contribution.update({key: value for key, (_, value) in labels.items() if value in models._CONTRIBUTION})
    return grades, contribution


async def _verify_available(client, plan, seed, profile, cutoff, state, pdf_client, official_origin, model_sizes):
    pool = []
    positions = {}
    index = {}
    batch_results = {}
    # Catalog searches and nominations both need a chance to reach full text.
    nominated_reads = _FULL_TEXT_BATCH
    remaining_reads = _FULL_TEXT_SHORTLIST - nominated_reads
    verify_slots = asyncio.Semaphore(2)
    nomination_slot = asyncio.Semaphore(1)
    visual_targets = set()
    survey_pdf_slot = _SURVEY_PDF_SLOT.get()
    visual_nominations = visual_documents = 1 if survey_pdf_slot is not None else _BASELINE_VISUAL_PAPERS
    visual_indexed = 1 if survey_pdf_slot is not None else 3
    visual = state.get('baseline_visual_rows') if official_origin is None and pdf_client is not None else None
    visual_slots = survey_pdf_slot if survey_pdf_slot is not None else asyncio.Semaphore(2)

    async def measure(row, saved_pdf, check_title):
        async with visual_slots:
            identifier = row.get('arxiv_id') or row['id']
            try:
                document = saved_pdf
                if not document and row.get('arxiv_id'):
                    document = await arxiv.download(pdf_client, row['arxiv_id'], pdf=True, priority=True)
                if not document:
                    trace.record(plan.name, 'vision.pdf_unavailable paper=%s', identifier)
                    return
                url, pdf = document
                trace.record(plan.name, 'vision.pdf_ready paper=%s model_input_id=%s source=%s', identifier,
                             row['id'], 'saved_pdf' if saved_pdf else 'arxiv_pdf')
                if check_title and not await asyncio.to_thread(baseline_vision.matches_pdf_title, pdf, row['title']):
                    metadata = await arxiv.abstract_metadata(pdf_client, row['arxiv_id'])
                    canonical_title = metadata.get('title')
                    if not canonical_title or not await asyncio.to_thread(baseline_vision.matches_pdf_title, pdf, canonical_title):
                        trace.record(plan.name, 'vision.identity_rejected paper=%s', identifier)
                        return
                    row = _direct_arxiv_row(row['arxiv_id'], canonical_title, metadata.get('publicationDate'),
                                            metadata.get('abstract', ''))
                    publication = row['publication_date'] or row.get('publication_floor')
                    if not eligible(row, seed, cutoff) or not baseline.date_supported(state.get('baseline_cutoff'), publication):
                        trace.record(plan.name, 'vision.eligibility_rejected paper=%s', identifier)
                        return
                trace.record(plan.name, 'vision.reading paper=%s model_input_id=%s', identifier, row['id'])
                measurements = await baseline_vision.read_baselines(pdf_client, plan, leaderboard.profile_scope(profile),
                                                                      row['id'], row['title'], url, pdf)
                visual.extend(item.model_dump(mode='json') for item in measurements)
                if measurements:
                    source = row.get('full_text_source') if saved_pdf else 'arxiv_pdf'
                    state.setdefault('baseline_visual_verified', []).append({**row, 'full_text_source': source})
            except (RuntimeError, ValueError, httpx.HTTPError) as error:
                trace.record(plan.name, 'vision.error paper=%s type=%s', identifier, type(error).__name__)

    def schedule_visual(row, saved_pdf=None, *, nominated=False, indexed=False, check_title=False):
        nonlocal visual_nominations, visual_documents, visual_indexed
        key = re.sub(r'v\d+$', '', row['arxiv_id']) if row.get('arxiv_id') else title_key(row['title'])
        publication_floor = row['publication_date'] or row.get('publication_floor') or f"{row['year'] or 0:04d}-01-01"
        if (visual is None or key in visual_targets or not (saved_pdf or row.get('arxiv_id'))
                or not baseline.date_supported(state.get('baseline_cutoff'), publication_floor)):
            trace.record(plan.name, 'vision.skipped paper=%s reason=%s', key,
                         'disabled' if visual is None else 'duplicate' if key in visual_targets
                         else 'missing_pdf' if not (saved_pdf or row.get('arxiv_id')) else 'publication_window')
            return
        lane = 'nomination' if nominated else 'index' if indexed else 'document'
        if not (visual_nominations if nominated else visual_indexed if indexed else visual_documents):
            trace.record(plan.name, 'vision.skipped paper=%s reason=quota lane=%s', key, lane)
            return
        if nominated:
            visual_nominations -= 1
        elif indexed:
            visual_indexed -= 1
        else:
            visual_documents -= 1
        visual_targets.add(key)
        trace.record(plan.name, 'vision.queued paper=%s lane=%s', key, lane)
        jobs.create_task(measure(dict(row), saved_pdf, check_title))

    async def collect_arxiv_index():
        for identifier, title, published, abstract in await catalog.arxiv_abstract_leads(client, plan, cutoff):
            row = _direct_arxiv_row(identifier, title, published, abstract)
            if eligible(row, seed, cutoff):
                schedule_visual(row, indexed=True, check_title=True)

    def document_ready(row, full_text, saved_pdf):
        # Start with sources that print the requested dataset near their results.
        if score_passages(full_text[1], plan.name, plan.metrics) or any(
            benchmark_pattern(plan.name).search(' '.join(str(item) for record in table['rows'] for item in record))
            for table in full_text[2]
        ):
            schedule_visual(row, saved_pdf)

    def publish_state():
        candidates, verified, proof, excerpts = [], [], {}, {}
        for screened, confirmed, own_proof, own_excerpts in batch_results.values():
            candidates.extend(screened)
            verified.extend(confirmed)
            proof.update(own_proof)
            excerpts.update(own_excerpts)

        def position(row):
            return positions[row['id']]

        state.update(candidates=sorted(candidates, key=position), verified=sorted(verified, key=position),
                     proof=proof, excerpts=excerpts)

    async def verify_batch(batch, read_limit, slots=verify_slots):
        key = batch[0]['id'] if batch else None

        def progress(candidates, verified, proof, excerpts):
            batch_results[key] = candidates, verified, proof, excerpts
            publish_state()

        async with slots:
            read_seconds = _RUN_SECONDS if any(row.get('catalog_direct') for row in batch) else None
            await verify(client, plan, [dict(row) for row in batch], progress,
                         pdf_client=pdf_client, pdf_limit=read_limit, official_origin=official_origin,
                         model_sizes=model_sizes, pdf_seconds=read_seconds,
                         on_document=document_ready if visual is not None else None)

    def enqueue(source_order, rows, *, nominated=False):
        nonlocal remaining_reads, nominated_reads
        eligible_rows = [row for row in rows if eligible(row, seed, cutoff)]
        if nominated:
            for row in eligible_rows:
                schedule_visual(row, nominated=True)
        for position, row in enumerate(eligible_rows):
            key = row['id']
            candidate = (source_order, position)
            positions[key] = min(positions.get(key, candidate), candidate)
        index.update({title_key(row['title']): row for row in eligible_rows})
        batch = distinct([*pool, *eligible_rows])[len(pool):185]
        if batch:
            pool.extend(batch)
            if nominated and nominated_reads:
                read_limit = min(len(batch), nominated_reads)
                nominated_reads -= read_limit
                jobs.create_task(verify_batch(batch, read_limit, nomination_slot))
            else:
                read_limit = min(len(batch), _FULL_TEXT_BATCH, remaining_reads)
                remaining_reads -= read_limit
                jobs.create_task(verify_batch(batch, read_limit))
        publish_state()

    @task
    async def retrieval():
        token = _RETRIEVAL_PROGRESS.set(enqueue)
        ranked_token = _RANKED_CATALOG.set(official_origin is not None)
        try:
            return await retrieve(client, plan, seed, cutoff)
        finally:
            _RANKED_CATALOG.reset(ranked_token)
            _RETRIEVAL_PROGRESS.reset(token)

    @task
    async def nominate(model):
        scoped_profile = {**profile, 'publication_cutoff': cutoff.isoformat()} if cutoff else profile
        return [entry.model_dump(mode='json') for entry in await models.nominate(plan, seed, scoped_profile, model)]

    async def collect_retrieval():
        initial, retrieved = await retrieval()
        index.update(retrieved)
        enqueue(0, [retrieved[key] for key in initial])

    async def collect_nomination(number, model):
        entries = await nominate(model)
        if entries:
            proposals = [[] for _ in models.MODELS]
            proposals[number] = [models.BibliographyEntry.model_validate(row) for row in entries]
            for entry in proposals[number]:
                identifier = _explicit_arxiv_id(entry.arxiv)
                if identifier:
                    direct = _direct_arxiv_row(identifier, entry.title)
                    if eligible(direct, seed, cutoff):
                        schedule_visual(direct, nominated=True, check_title=True)
            names, _ = await resolve(client, dict(index), proposals)
            enqueue(10 + number, names, nominated=True)

    async with asyncio.TaskGroup() as jobs:
        jobs.create_task(collect_retrieval())
        if visual is not None:
            jobs.create_task(collect_arxiv_index())
        for number, model in enumerate(models.MODELS):
            jobs.create_task(collect_nomination(number, model))
    if not pool:
        await verify_batch([], 0)
    pool.sort(key=lambda row: positions[row['id']])
    return pool


async def _group(client, plan, seed, profile, cutoff, state, *, pdf_client):
    fields = ('candidates', 'verified', 'proof', 'excerpts')
    official_origin = None
    scope = leaderboard.profile_scope(profile)
    model_sizes = None
    if requests_official_test(scope):
        origin = arxiv.arxiv_id(seed.get('arxiv_id') or plan.arxiv) or ''
        official_origin = re.sub(r'v\d+$', '', origin)
        model_sizes = requested_model_size_range(scope)

    @task
    async def verify_pool():
        pool = await _verify_available(client, plan, seed, profile, cutoff, state, pdf_client, official_origin, model_sizes)
        verification = {key: state[key] for key in fields}
        verification.update(baseline_visual_rows=state.get('baseline_visual_rows', []),
                            baseline_visual_verified=state.get('baseline_visual_verified', []))
        return pool, verification

    pool, verification = await verify_pool()
    state.update(verification)
    candidates, verified, proof, excerpts = (state[key] for key in fields)
    if not verified:
        return
    state['edges'] = await task(references)(client, verified)
    if seed.get('documentation'):
        return
    recommendations = await task(get_recommendations)(client, plan, seed, verified, pool, cutoff)
    searched_ids = {r['id'] for r in pool}
    recommendations = [r for r in distinct(pool + recommendations) if r['id'] not in searched_ids]

    @task
    async def verify_recommendations():
        verified_state = {}

        def progress(screened, confirmed, rec_proof, rec_excerpts):
            verified_state.update(candidates=distinct(candidates + screened), verified=distinct(verified + confirmed),
                                  recommendations=confirmed,
                                  proof={**proof, **rec_proof}, excerpts={**excerpts, **rec_excerpts})
            state.update(verified_state)

        await verify(client, plan, [dict(row) for row in recommendations], progress,
                     pdf_client=pdf_client, pdf_seconds=_RECOMMENDATION_PDF_SECONDS,
                     official_origin=official_origin, model_sizes=model_sizes)
        return verified_state

    state.update(await verify_recommendations())


def _result(groups, limit):
    candidates, verified, rankings, annotations = [], [], {}, {}
    baseline_groups = []
    for plan, state in groups:
        scope = state.get('search_scope')
        verified_here = distinct([*state.get('verified', []), *state.get('baseline_visual_verified', [])])
        candidates.extend(state.get('candidates', []))
        verified.extend(verified_here)
        rankings.setdefault(scope, []).append(verified_here)
        within = {r['id'] for r in verified_here}
        cutoff = state.get('baseline_cutoff')
        observations = [baseline.BaselineMeasurement.model_validate(item) for item in state.get('baseline_visual_rows', ())]
        for row in state.get('candidates', []):
            key = row['id']
            proof = (state.get('proof', {}).get(key) or state.get('excerpts', {}).get(key) or {})
            annotation = {
                'benchmark': plan.name, 'verified': key in within, 'evidence': proof.get('text', '')[:700],
                'references': [ref for ref in state.get('edges', {}).get(key, []) if ref in within],
            }
            if scope:
                annotation['searchScope'] = scope
            if key in within and proof.get('official_test'):
                annotation['sourceUrl'] = proof['url']
                if metric_values := proof.get('metric_values'):
                    annotation['metricValues'] = metric_values
                if urls := proof.get('protocol_source_urls'):
                    annotation['protocolSourceUrls'] = urls
            if baseline.date_supported(cutoff, row['publication_date']):
                observations.extend(baseline.BaselineMeasurement.model_validate(item) for item in proof.get('baseline_rows', ()))
            annotations.setdefault(key, []).append(annotation)
        if not state.get('baseline_official') and state.get('sota'):
            verified_observations = list(state.get('baseline_observations', ()))
            baseline.publish_observations(verified_observations, state['sota'].results, cutoff)
            observations.extend(baseline.BaselineMeasurement.model_validate(item) for item in verified_observations)
        if observations:
            baseline_groups.append(baseline.BenchmarkBaselines(
                benchmark=plan.name, task=plan.task, results=baseline.distinct(observations)))
    def interleave(orders):
        return [row for layer in zip_longest(*orders) for row in layer if row is not None]

    identities = set()
    raw_ranked = interleave([_distinct_rows(interleave(orders), identities) for orders in rankings.values()])
    seen = {}
    for row in [*candidates, *verified, *raw_ranked]:
        previous = seen.setdefault(row['id'], row)
        if not previous.get('full_text_source') and (row.get('full_text_source') or not previous['abstract']):
            seen[row['id']] = row
    metadata = []
    for key, row in seen.items():
        paper = _scholar._to_metadata({**row['raw'], 'abstract': row['abstract']})
        if row.get('catalog_direct') or row['id'].startswith('ARXIV:'):
            paper.source_provider = 'arxiv'
        source = row.get('full_text_source') or ('abstract_only' if row['abstract'].strip() else 'unavailable')
        paper.metadata_json = json.dumps({**row['raw'], 'm3Benchmarks': annotations.get(key, []),
                                          'm3FullTextSource': source}, ensure_ascii=False)
        metadata.append(paper)
    verified_ids = list(dict.fromkeys(r['id'] for r in verified))
    ranked_ids = [r['id'] for r in raw_ranked[:limit]]
    results = [state['sota'] for _, state in groups if 'sota' in state
               and (not state.get('survey') or state['sota'].origin_url)]
    return BenchmarkSearchResult(candidates=metadata, verified=verified_ids, ranked=ranked_ids,
                                 sota=results, baselines=baseline_groups)


def _profile(request):
    return {'query': request.query, 'originalIdea': request.original_idea, 'fields': request.fields}


def _scope_cutoff(request, profile, independent):
    cutoff = request.from_publication_date
    if independent:
        constraints = profile['fields'].get('constraints') or []
        dates = [day for value in (profile['query'], *constraints) for day in _scope_start_dates(value)]
        cutoff = max(dates + ([cutoff] if cutoff else []), default=None)
    elif request.profile_from_publication_date and (cutoff is None or request.profile_from_publication_date > cutoff):
        cutoff = request.profile_from_publication_date
    if cutoff is None and profile.get('survey'):
        scope = profile['query'] if independent else leaderboard.profile_scope(profile)
        if _RECENT.search(scope) and (day := baseline.date_cutoff(None, scope)):
            cutoff = date.fromisoformat(day)
    return cutoff


async def _discover_benchmarks(client, profile, cutoff):
    if not cutoff and (metrics := leaderboard.robustbench_metrics(profile)):
        return [models.BenchmarkPlan(name='CIFAR-10', seed_title=leaderboard.ROBUST_ORIGIN, arxiv='2010.09670',
                                     task='Adversarially robust image classification',
                                     terms=['adversarial robustness'], metrics=list(metrics), aliases=['RobustBench'])]
    plans = await models.propose(profile)
    return await catalog.expand_proposals(client, plans, profile)


async def benchmark_options(request: BenchmarkSearchRequest) -> list[BenchmarkChoice]:
    """List plans for the profile without launching any literature search."""
    async with httpx.AsyncClient(timeout=8) as client:
        with tracing_context(enabled=False):
            profiles = await models.search_profiles(_profile(request))

            async def choices(profile):
                cutoff = _scope_cutoff(request, profile, len(profiles) > 1)
                plans = await _discover_benchmarks(client, profile, cutoff)
                return [BenchmarkChoice(plan=plan, query=profile['query'], scope=profile.get('search_scope'),
                                        survey=bool(profile.get('survey')), fields=profile['fields']) for plan in plans]

            results = await asyncio.gather(*(choices(profile) for profile in profiles), return_exceptions=True)
    options = []
    failures = []
    for result in results:
        if isinstance(result, BaseException):
            failures.append(result)
        else:
            options.extend(result)
    if failures and len(failures) == len(results):
        raise failures[0]
    return options


def _workflow(saver, client, pdf, groups):
    @task
    async def resolve_scopes(profile):
        return await models.search_profiles(profile)

    @task
    async def discover(profile, cutoff):
        return [plan.model_dump(mode='json') for plan in await _discover_benchmarks(client, profile, cutoff)]

    @task
    async def run_benchmark(proposed, progress, profile, cutoff):
        @task
        async def confirm():
            return await seed_for(client, proposed, profile)

        seed = await confirm()
        trace.record(proposed.name, 'origin.checked status=%s source=%s', 'confirmed' if seed else 'unavailable',
                     ('documentation' if seed.get('documentation') else 'paper') if seed else '-')
        plan = _sota_plan(proposed, seed) if seed else proposed
        progress.update(plan=plan, sota=sota.snapshot(plan, seed))
        scope = leaderboard.profile_scope(profile)
        progress['baseline_cutoff'] = baseline.date_cutoff(cutoff, scope)
        progress['baseline_official'] = requests_official_test(scope)
        progress.setdefault('baseline_observations', [])
        progress.setdefault('baseline_visual_rows', [])
        progress['sota_query'] = profile['query']
        if sota.all_windows_requested(leaderboard.profile_scope(profile)):
            progress['sota'].ranking_scope = 'all_windows'
        robust_metrics = leaderboard.robustbench_metrics(profile) if cutoff is None else ()
        if not seed and not robust_metrics:
            return {'plan': plan.model_dump(mode='json'), 'sota': progress['sota'].model_dump(mode='json')}
        official_requested = leaderboard.requested(plan, profile)
        submission_dates = official_requested and leaderboard.requests_submission_dates(profile)
        ranking_requested = _RANKING_REQUEST.search(scope)
        search_leaders = (
            (not profile.get('survey') and not progress['baseline_official'])
            or official_requested or bool(robust_metrics or ranking_requested)
        )
        if seed and seed.get('documentation'):
            search_leaders = False

        @task
        async def leaders():
            state = {'sota': progress['sota'], 'sota_query': profile['query'],
                     'baseline_observations': progress['baseline_observations'],
                     'baseline_cutoff': progress['baseline_cutoff'], 'baseline_official': progress['baseline_official']}
            if robust_metrics:
                board = await leaderboard.search_robustbench(pdf, plan, seed, robust_metrics)
                return {'sota': board.model_dump(mode='json'), 'sota_examined': [], 'sota_citations': []}
            if official_requested:
                try:
                    async with asyncio.timeout(20):
                        if official := await leaderboard.search(pdf, plan, seed, cutoff, date.today(),
                                                               submission_dates=submission_dates):
                            return {'sota': official.model_dump(mode='json'), 'sota_examined': [], 'sota_citations': []}
                except TimeoutError:
                    log.info('M3 official leaderboard reached its time budget')
                if submission_dates:
                    return {'sota': state['sota'].model_dump(mode='json'), 'sota_examined': [], 'sota_citations': []}
            await _search_sota(client, pdf, plan, seed, cutoff, state)
            return {**state, 'sota': state['sota'].model_dump(mode='json'),
                    'sota_visual_examined': sorted(state.get('sota_visual_examined', ())),
                    'sota_examined': sorted(state.get('sota_examined', ())), 'sota_citations': sorted(state.get('sota_citations', ()))}

        async def publish_leaders():
            state = await leaders()
            progress.update(sota=BenchmarkSota.model_validate(state['sota']),
                            baseline_observations=state.get('baseline_observations', progress['baseline_observations']),
                            sota_visual_pages=state.get('sota_visual_pages', 0),
                            sota_visual_candidates=state.get('sota_visual_candidates', []),
                            sota_visual_examined=set(state.get('sota_visual_examined', ())),
                            sota_examined=set(state['sota_examined']), sota_citations=set(state['sota_citations']),
                            sota_pending=state.get('sota_pending', {}))

        async with asyncio.TaskGroup() as work:
            if search_leaders:
                work.create_task(publish_leaders())
            if seed:
                work.create_task(_group(client, plan, seed, profile, cutoff, progress, pdf_client=pdf))

        if seed and pdf is not None and _SURVEY_PDF_SLOT.get() is not None and _SEARCH_DEADLINE.get() is None:
            await _retry_survey_document(plan, pdf, progress)

        @task
        async def recover():
            if search_leaders and not submission_dates and not robust_metrics:
                await _recover_sota(client, pdf, plan, seed, cutoff, progress)
            return progress['sota'].model_dump(mode='json')

        internal = {'plan', 'sota', 'sota_examined', 'sota_citations', 'sota_query', 'sota_visual_pages', 'sota_pending',
                    'sota_visual_candidates', 'sota_visual_examined'}
        result = {key: value for key, value in progress.items() if key not in internal}
        return {**result, 'plan': plan.model_dump(mode='json'), 'sota': await recover()}

    @entrypoint(checkpointer=saver)
    async def m3_benchmark_search(payload):
        request = BenchmarkSearchRequest.model_validate(payload)
        choice = request.selection
        if choice is None:
            profiles = await resolve_scopes(_profile(request))
        else:
            fields = choice.fields
            if fields is None:
                fields = {'topic': choice.scope} if choice.scope else request.fields
            original_idea = choice.query if choice.scope else request.original_idea
            profiles = [{'query': choice.query, 'originalIdea': original_idea, 'fields': fields,
                         'search_scope': choice.scope, 'survey': choice.survey}]
        independent = len(profiles) > 1
        failures = []

        async def search_scope(index, scoped_profile):
            cutoff = _scope_cutoff(request, scoped_profile, independent or bool(choice and choice.scope))

            async def publish_benchmark(progress):
                try:
                    result = await run_benchmark(progress['plan'], progress, scoped_profile, cutoff)
                except Exception as error:
                    if not independent:
                        raise
                    failures.append(error)
                    log.exception('M3 benchmark failed in an independent search scope')
                    return
                progress.update({**result, 'plan': models.BenchmarkPlan.model_validate(result['plan']),
                                 'sota': BenchmarkSota.model_validate(result['sota'])})

            try:
                plans = [choice.plan.model_dump(mode='json')] if choice else await discover(scoped_profile, cutoff)
            except Exception as error:
                if not independent:
                    raise
                failures.append(error)
                log.exception('M3 discovery failed in an independent search scope')
                return
            trace.record('-', 'scope.planned index=%d relation=%s survey=%s benchmarks=%s', index,
                         scoped_profile.get('scope_relation'), scoped_profile.get('survey'),
                         [plan['name'] for plan in plans])
            scope = leaderboard.profile_scope(scoped_profile)
            slot = (asyncio.Semaphore(1) if scoped_profile.get('survey')
                    and not requests_official_test(scope) and not _RANKING_REQUEST.search(scope) else None)
            token = _SURVEY_PDF_SLOT.set(slot)
            try:
                async with asyncio.TaskGroup() as benchmarks:
                    for value in plans:
                        plan = models.BenchmarkPlan.model_validate(value)
                        progress = {'plan': plan, 'sota': sota.snapshot(plan, None), 'scope_order': index,
                                    'search_scope': scoped_profile.get('search_scope'), 'survey': scoped_profile.get('survey')}
                        groups.append(progress)
                        benchmarks.create_task(publish_benchmark(progress))
            finally:
                _SURVEY_PDF_SLOT.reset(token)

        async with asyncio.TaskGroup() as work:
            for index, scoped_profile in enumerate(profiles):
                work.create_task(search_scope(index, scoped_profile))
        if failures and saver is not None:
            raise _PartialScopeSearch from failures[0]
        return _result(_ordered_groups(groups), request.limit).model_dump(mode='json')

    return m3_benchmark_search


def _ordered_groups(groups):
    return [(state['plan'], state) for state in sorted(groups, key=lambda state: state['scope_order'])]


def _scope_start_dates(value):
    if isinstance(value, dict):
        if value.get('deferred') or value.get('not_applicable'):
            return []
        value = value.get('value')
    if not isinstance(value, str):
        return []
    years = (int(match['year']) + bool(match['exclusive'])
             for clause in re.split(r'[;.!?\n]', value) if not _DATE_EXCLUSION.search(clause)
             for match in _SCOPED_START_YEAR.finditer(clause))
    return [date(year, 1, 1) if year <= date.max.year else date.max for year in years]


async def benchmark_search(request: BenchmarkSearchRequest, *, progressive=False, on_snapshot=None):
    token = trace.run_id.set(str(request.run_id or '-'))
    try:
        trace.record('-', 'search.started progressive=%s', progressive)
        result = await _run_search(request, progressive=progressive, on_snapshot=on_snapshot)
        trace.record('-', 'search.completed ranked=%d scores=%d', len(result.ranked),
                     sum(len(group.results) for group in result.baselines))
        return result
    except asyncio.CancelledError:
        trace.record('-', 'search.cancelled')
        raise
    except Exception as error:
        trace.record('-', 'search.failed type=%s', type(error).__name__)
        raise
    finally:
        trace.run_id.reset(token)


async def _run_search(request, *, progressive, on_snapshot):
    if not (settings.cloudflare_account_id and settings.cloudflare_api_token):
        return BenchmarkSearchResult()
    groups = []
    payload = request.model_dump(mode='json', by_alias=True, exclude={'selection'} if request.selection is None else None)
    version = b'progressive-papers-v5\n' if progressive else b'verified-order-shared-full-text-v33\n'
    fingerprint = sha256(version + json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    directory = settings.m3_checkpoint_dir if request.run_id else None
    config = {'configurable': {'thread_id': fingerprint}}
    try:
        async with (
            asyncio.timeout(None if progressive else _RUN_SECONDS) as budget,
            checkpoint(directory, fingerprint) as saver,
            httpx.AsyncClient(timeout=8) as client,
            httpx.AsyncClient(timeout=4) as pdf_client,
        ):
            token = _SEARCH_DEADLINE.set(budget.when())
            try:
                with tracing_context(enabled=False):
                    graph = _workflow(saver, client, pdf_client, groups)
                    snapshot = await graph.aget_state(config) if directory else None
                    if snapshot and snapshot.created_at and not snapshot.next and snapshot.values is not None:
                        return BenchmarkSearchResult.model_validate(snapshot.values)
                    async with _SLOT:
                        run = graph.ainvoke(None if snapshot and snapshot.next else payload, config, durability='sync')
                        if on_snapshot is None:
                            output = await run
                        else:
                            search = asyncio.create_task(run)
                            previous = None
                            try:
                                while not search.done():
                                    await asyncio.wait({search}, timeout=3)
                                    result = _result(_ordered_groups(groups), request.limit)
                                    if (result.ranked or result.baselines or (request.selection and result.candidates)) and result != previous:
                                        on_snapshot(result)
                                        previous = result
                                output = await search
                            finally:
                                if not search.done():
                                    search.cancel()
                                    with suppress(asyncio.CancelledError):
                                        await search
                    return BenchmarkSearchResult.model_validate(output)
            finally:
                _SEARCH_DEADLINE.reset(token)
    except TimeoutError:
        trace.record('-', 'search.deadline returning_partial=true')
    except _PartialScopeSearch:
        if progressive:
            raise
        log.info('M3 returned completed scopes while keeping failed scopes available for retry')
    return _result(_ordered_groups(groups), request.limit)


async def stream_benchmark_search(request):
    snapshots = asyncio.Queue(maxsize=1)

    def publish(result):
        if snapshots.full():
            snapshots.get_nowait()
        snapshots.put_nowait(result)

    async def run():
        try:
            return await benchmark_search(request, progressive=True, on_snapshot=publish)
        finally:
            publish(None)

    search = asyncio.create_task(run())
    try:
        while True:
            try:
                async with asyncio.timeout(5):
                    snapshot = await snapshots.get()
            except TimeoutError:
                yield 'heartbeat', None
                continue
            if snapshot is None:
                yield 'completed', await search
                return
            yield 'running', snapshot
    finally:
        if not search.done():
            search.cancel()
        with suppress(asyncio.CancelledError):
            await search
