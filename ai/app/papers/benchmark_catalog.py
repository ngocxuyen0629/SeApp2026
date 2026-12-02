"""Bounded Papers with Code catalog lookups for M3 candidate discovery."""

import asyncio
from datetime import date
from html import unescape
from itertools import zip_longest
import logging
import re
from threading import Lock
from time import monotonic
from urllib.parse import urlsplit

import httpx
from pydantic import ValidationError

from ..core.paper_identity import arxiv_id
from . import benchmark_models as models
from .benchmark_evidence import abstract_metric_pattern, documented_primary_metric
from .benchmark_models import BenchmarkPlan, ProposalFailure
from .benchmark_text import benchmark_pattern

log = logging.getLogger(__name__)

_BASE = 'https://paperswithcode.co/api/v1'
_DISCOVERY_LIMIT = 3
_TASK_QUERY_LIMIT = 2
_PAPER_LIMIT = 8
_cooldown_lock = Lock()
_retry_at = 0.0


async def _rows(client, path, **params):
    global _retry_at
    if not callable(getattr(client, 'get', None)):
        return []
    with _cooldown_lock:
        if monotonic() < _retry_at:
            return []
    try:
        async with asyncio.timeout(2.5):
            response = await client.get(_BASE + path, params=params, follow_redirects=False)
            if response.status_code == 429:
                log.info('M3 catalog %s rate limited', path)
                retry = response.headers.get('retry-after', '')
                delay = int(retry) if retry.isascii() and retry.isdecimal() and len(retry) <= 8 else 60
                with _cooldown_lock:
                    _retry_at = max(_retry_at, monotonic() + max(delay, 1))
                return []
            response.raise_for_status()
            data = response.json()
    except (httpx.HTTPError, ValueError, TimeoutError) as error:
        log.info('M3 catalog %s failed (%s)', path, type(error).__name__)
        return []
    results = data.get('results') if isinstance(data, dict) else None
    return [row for row in results if isinstance(row, dict)] if isinstance(results, list) else []


def _key(value):
    return ''.join(char for char in value.casefold() if char.isalnum() or char == '+') if isinstance(value, str) else ''


def _catalog_id(value):
    return str(value) if isinstance(value, (str, int)) and re.fullmatch(r'[0-9]{1,18}', str(value)) else None


def _task_queries(plans):
    # Try a distinct capability before spending another query on a synonym.
    variants = []
    for plan in plans:
        terms = {}
        for term in (*plan.terms, *plan.sota_terms, plan.task):
            query = ' '.join(term.split())
            key = _key(query)
            if 2 <= len(query) <= 90 and key and key != _key(plan.name):
                terms.setdefault(key, (query, plan))
        variants.append(list(terms.items()))
    queries = {}
    for layer in zip_longest(*variants):
        for item in layer:
            if item:
                queries.setdefault(*item)
                if len(queries) == _TASK_QUERY_LIMIT:
                    return list(queries.items())
    return list(queries.items())[:_TASK_QUERY_LIMIT]


def _origin_arxiv(dataset):
    url = dataset.get('paper_url')
    if identifier := arxiv_id(url):
        return identifier
    if not isinstance(url, str):
        return None
    try:
        parsed = urlsplit(url)
    except ValueError:
        return None
    if parsed.scheme == 'https' and parsed.netloc.lower() == 'paperswithcode.co':
        return arxiv_id(parsed.path.removeprefix('/paper/')) if parsed.path.startswith('/paper/') else None
    return None


def _original_dataset(row):
    name, title = row.get('name'), row.get('introducing_paper_title')
    if (isinstance(name, str) and 2 <= len(name.strip()) <= 100
            and isinstance(title, str) and 2 <= len(title.strip()) <= 450
            and not (row.get('variant_type') or row.get('parent_dataset_id') or row.get('split_name'))
            and (identifier := _origin_arxiv(row))):
        return {'name': name.strip(), 'seed_title': title.strip(), 'arxiv': identifier}


def _profile_topic(profile):
    fields = profile.get('fields') or {}
    return ' '.join(str(fields.get('topic') or profile.get('query') or '').split())[:150]


def _catalog_plan(row, profile):
    original = _original_dataset(row)
    if not original:
        return None
    known_metric = documented_primary_metric(original['arxiv'])
    declared = row.get('allowed_metrics')
    metric_names = [name.strip() for name in (declared or []) if isinstance(name, str) and 1 <= len(name.strip()) <= 100
                    ] if isinstance(declared, (dict, list)) else []
    names = metric_names or list(known_metric[:1])
    if not names:
        return None
    topic = _profile_topic(profile)
    requested = str((profile.get('fields') or {}).get('outcome_measure') or '')
    explicit = re.search(r'\b(?:accuracy|f1|precision|recall|wer|cer|miou|anls|levenshtein similarity)\b', requested, re.I)
    if explicit:
        names = [name for name in names if abstract_metric_pattern(
            known_metric if known_metric and name == known_metric[0] else [name]).search(requested)]
    if names and len(topic) >= 2:
        return BenchmarkPlan(**original, task=topic, terms=[topic], metrics=names[:8])
    return None


async def _scoped_catalog_choice(client, candidates, profile):
    if not candidates:
        return []
    items = [{'id': identifier, 'title': plan.name, 'citation_count': None,
              'abstract': f'{plan.seed_title}. {descriptor} Documented metric: {", ".join(plan.metrics)}.'}
             for identifier, (plan, descriptor) in list(candidates.items())[:6]]
    labels = await models.decide(
        client, items,
        'Check benchmark compatibility with the requested dataset modality, task, and evaluation split in the profile. '
        'Model sizes, authorship, and dates apply later to retrieved papers. A public official test split satisfies '
        'a public held-out test request. Reject explicitly excluded benchmarks and requests for private or unreleased data.',
        {'matches': 'The original source description establishes the exact requested scope.',
         'other': 'The scope differs or is not established.'},
        profile={'topic': _profile_topic(profile), 'query': str(profile.get('query') or '')[:450],
                 'constraints': str((profile.get('fields') or {}).get('constraints') or '')[:450]},
    )
    matched = [item['id'] for item in items if labels and labels.get(item['id'], ('other', None))[0] == 'matches']
    return [candidates[matched[0]][0]] if len(matched) == 1 else []


async def _explicit_fallback(client, profile):
    fields = profile.get('fields') or {}
    query = str(profile.get('query') or '')
    structured = [fields.get('benchmark'), fields.get('dataset')]
    possible_conflict = re.search(r'\b(?:exclude|avoid|except|private|unreleased|not)\b',
                                  query + ' ' + str(fields.get('constraints') or ''), re.I)
    words = re.findall(r'[A-Za-z][A-Za-z0-9_.+\-]{2,38}', query)
    named = structured + [word.rstrip('.') for word in words if sum(char.isupper() for char in word) >= 2
                          or (len(word) >= 4 and any(char.isdigit() for char in word))]
    candidates = {}
    for name in list(dict.fromkeys(name for name in named if isinstance(name, str) and 2 <= len(name) <= 100))[:2]:
        for row in await _rows(client, '/datasets/', q=name, page_size=5):
            if _key(name) != _key(row.get('name')) or not (plan := _catalog_plan(row, profile)):
                continue
            if name in structured and not possible_conflict:
                return [plan]
            if identifier := _catalog_id(row.get('id')):
                candidates.setdefault(identifier, (plan, str(row.get('description') or '')[:700]))
    return await _scoped_catalog_choice(client, candidates, profile)


async def _task_fallback(client, profile):
    topic = _profile_topic(profile)
    generic = {'english', 'single', 'multi', 'find', 'compare', 'search', 'public', 'benchmark', 'recent', 'best'}
    anchor = next((word for word in re.findall(r'[^\W\d_]{3,32}', topic.casefold()) if word not in generic), None)
    if not anchor:
        return []
    tasks = await _rows(client, '/tasks/', q=anchor, page_size=_DISCOVERY_LIMIT)
    identifiers = [identifier for row in tasks if (identifier := _catalog_id(row.get('id')))]
    groups = await asyncio.gather(*(_rows(client, '/datasets/', task=identifier, page_size=12)
                                    for identifier in identifiers[:_DISCOVERY_LIMIT]))
    candidates = {}
    for group in groups:
        for row in group:
            if (plan := _catalog_plan(row, profile)) and (identifier := _catalog_id(row.get('id'))):
                descriptor = str(row.get('description') or row.get('short_description') or '')[:700]
                candidates.setdefault(identifier, (plan, descriptor))
    return await _scoped_catalog_choice(client, candidates, profile)


async def discover(client, plans: list[BenchmarkPlan]) -> list[BenchmarkPlan]:
    """Add a catalog candidate with an introducing paper for a matched task."""
    selected = list(plans[:_DISCOVERY_LIMIT])
    if len(selected) >= _DISCOVERY_LIMIT:
        return selected
    seen = {_key(name) for plan in selected for name in (plan.name, *plan.aliases)}
    visited_tasks = set()
    for key, (query, plan) in _task_queries(selected):
        tasks = await _rows(client, '/tasks/', q=query, page_size=5)
        task_id = next((_catalog_id(task.get('id')) for task in tasks
                        if key in {_key(task.get('name')), _key(task.get('slug'))}
                        and _catalog_id(task.get('id'))), None)
        if task_id is None:
            log.info('M3 catalog discovery found no matching task')
            continue
        if task_id in visited_tasks:
            continue
        visited_tasks.add(task_id)
        for dataset in await _rows(client, '/datasets/', task=task_id, page_size=6):
            original = _original_dataset(dataset)
            if not original or not _key(original['name']) or _key(original['name']) in seen:
                continue
            selected.append(plan.model_copy(update={**original, 'doi': None, 'aliases': []}))
            return selected
    return selected


async def expand_proposals(client, proposals, profile):
    if not isinstance(proposals, ProposalFailure):
        if not proposals:
            return []
        expanded = await discover(client, proposals)
        additions = expanded[len(proposals):]
        if not additions:
            return expanded
        answer = await models._json(
            'The proposed benchmarks already match the task. Add a catalog candidate only if its '
            'introducing paper clearly establishes all the requested protocols and constraints. '
            'Shared topic words do not establish the same protocol. If uncertain return {"index":null}. '
            'Otherwise return {"index":0} with the zero-based candidate number.',
            {'profile': profile, 'known': [plan.name for plan in proposals],
             'candidates': [{'name': plan.name, 'introducing_paper': plan.seed_title} for plan in additions]},
            models.MODELS[0], tokens=200, timeout=5, stage='expand_benchmark_catalog',
        )
        index = answer.get('index')
        return [*proposals, additions[index]] if type(index) is int and 0 <= index < len(additions) else proposals

    if profile.get('survey'):
        alternate = await models.propose(profile, models.MODELS[1], timeout=22)
        if isinstance(alternate, list) and alternate:
            return alternate

    # The task query comes from the caller even when the proposal model gives no usable plan.
    task = ' '.join(str(profile.get('query') or '').split())[:150]
    if len(task) < 2:
        return []
    rows = await _rows(client, '/datasets/', q=task, page_size=5)
    candidates = [
        {**original, 'description': str(row.get('description') or '')[:600]}
        for row in rows if (original := _original_dataset(row))
    ]
    if not candidates:
        # The dataset index may only match names. Ground one alternate proposal in the catalog.
        log.info('M3 catalog fallback found no eligible dataset after %s', proposals.value)
        if named := await _explicit_fallback(client, profile):
            return named
        if not profile.get('survey'):
            alternate = await models.propose(profile, models.MODELS[1], timeout=12)
        if not isinstance(alternate, list):
            return await _task_fallback(client, profile)
        if not alternate:
            return []
        plan = alternate[0]
        matches = await _rows(client, '/datasets/', q=plan.name, page_size=5)
        name = _key(plan.name)
        for row in matches:
            if (original := _original_dataset(row)) and _key(original['name']) == name:
                return [plan.model_copy(update={**original, 'doi': None})]
        return []
    answer = await models._json(
        'Select only a catalog entry whose description and introducing paper support the exact requested '
        'task and constraints. Private, unreleased, or custom requirements cannot be met by proxy data. '
        'Return {"index":null} when there is no exact match, otherwise {"index":0,"task":"English task",'
        '"terms":["search term"],"metrics":["metric"]} with the zero-based index of the entry.',
        {'profile': profile, 'candidates': candidates}, models.MODELS[1], tokens=600, timeout=7,
        stage='select_benchmark_catalog',
    )
    index = answer.get('index')
    if type(index) is not int or not 0 <= index < len(candidates):
        return []
    candidate = candidates[index]
    try:
        return [BenchmarkPlan(name=candidate['name'], seed_title=candidate['seed_title'],
                              arxiv=candidate['arxiv'], task=answer.get('task'),
                              terms=answer.get('terms'), metrics=answer.get('metrics'))]
    except ValidationError:
        log.info('M3 catalog fallback returned an invalid plan')
        return []


def _publication_supported(value, cutoff):
    if cutoff is None:
        return True
    try:
        return date.fromisoformat(value) >= cutoff
    except (TypeError, ValueError):
        return False


async def _paper_evaluations(client, plan, cutoff, *, ranked):
    key = _key(plan.name)
    datasets = await _rows(client, '/datasets/', q=plan.name, page_size=5)
    dataset_ids = {
        identifier for row in datasets
        if key in {_key(row.get('name') or row.get('slug')), _key(row.get('full_name'))}
        and (identifier := _catalog_id(row.get('id')))
    }
    if len(dataset_ids) != 1:
        return []
    dataset_id = next(iter(dataset_ids))
    evaluations = await _rows(client, '/evaluations/', dataset_id=dataset_id,
                              ordering='best_rank' if ranked else '-created_at', page_size=36 if ranked else 24)
    return [(re.sub(r'v\d+$', '', identifier, flags=re.I), row) for row in evaluations
        if _catalog_id(row.get('dataset_id')) == dataset_id
        and _publication_supported(row.get('paper_published_date'), cutoff)
        and (identifier := arxiv_id(row.get('paper_arxiv_id')))
    ]


async def paper_ids(client, plan: BenchmarkPlan, cutoff: date | None, *, ranked=False) -> list[str]:
    """Find paper IDs from evaluations linked to the exact benchmark."""
    evaluations = await _paper_evaluations(client, plan, cutoff, ranked=ranked)
    return list(dict.fromkeys('ARXIV:' + identifier for identifier, _ in evaluations))[:_PAPER_LIMIT]


async def paper_leads(client, plan: BenchmarkPlan, cutoff: date | None, *, prefer_scored=False):
    """Use the ranked catalog as paper leads only, never as score evidence."""
    evaluations = await _paper_evaluations(client, plan, cutoff or date.min, ranked=True)
    candidates = {}
    for identifier, row in evaluations:
        title = row.get('paper_title')
        if isinstance(title, str) and 2 <= len(title.strip()) <= 450:
            previous = candidates.get(identifier)
            lead = (bool(row.get('metric_values')), identifier, title.strip(), row['paper_published_date'])
            if previous is None or (prefer_scored and lead[0] and not previous[0]):
                candidates[identifier] = lead
    if prefer_scored:
        ordered = sorted(candidates.values(), key=lambda paper: (paper[0], paper[3]), reverse=True)
        return [paper[1:] for paper in ordered[:_PAPER_LIMIT]]
    shortlist = [paper[1:] for paper in list(candidates.values())[:_PAPER_LIMIT]]
    # Cover older comparison papers within the requested window before opening the newest variants.
    return sorted(shortlist, key=lambda paper: paper[2])


async def arxiv_abstract_leads(client, plan, cutoff):
    """Find recent arXiv DOI records with reported metrics near the benchmark."""
    if not callable(getattr(client, 'get', None)):
        return []
    clean = lambda value: ' '.join(re.findall(r'[\w@-]+', value))
    name = clean(plan.name)
    metrics = {clean(re.sub(r'\([^)]*\)', '', value)) for value in plan.metrics}
    metrics.update(term for value in plan.metrics for term in re.findall(r'\b[A-Z]{2,}\b', value))
    terms = ' OR '.join(f'"{metric}"' for metric in sorted(metrics - {''}))
    year = date.today().year
    first_year = cutoff.year if cutoff else year - 3
    match = f'("{name}" AND ({terms}))' if terms else f'"{name}"'
    try:
        async with asyncio.timeout(5):
            response = await client.get('https://api.datacite.org/dois', params={
                'query': f'prefix:10.48550 AND publicationYear:[{first_year} TO {year}] AND descriptions.description:{match}',
                'page[size]': 50,
            }, follow_redirects=False)
            response.raise_for_status()
            records = response.json()['data']
    except (httpx.HTTPError, TimeoutError, ValueError, KeyError, TypeError):
        return []
    if not isinstance(records, list):
        return []
    dataset = benchmark_pattern(plan.name)
    metric = abstract_metric_pattern(plan.metrics)
    raw_score = re.compile(r'\s*(?:(?:of|is|was|at)\s+|[:=]\s*)?[+−-]?\d+(?:\.\d+)?\b'
                           r'(?![.,]\d|\s*(?:episodes?|steps?|samples?|parameters?|runs?)\b)', re.I)
    leads = []
    for record in records:
        if not isinstance(record, dict) or not isinstance(attributes := record.get('attributes'), dict):
            continue
        doi = attributes.get('doi')
        if not isinstance(doi, str) or not doi.casefold().startswith('10.48550/arxiv.') or not (identifier := arxiv_id(doi)):
            continue
        title = next((unescape(item['title']) for item in attributes.get('titles', []) or []
                      if isinstance(item, dict) and isinstance(item.get('title'), str)), '')
        abstracts = [unescape(item['description'])[:4200] for item in attributes.get('descriptions', []) or []
                     if isinstance(item, dict) and item.get('descriptionType') == 'Abstract'
                     and isinstance(item.get('description'), str)]
        published = sorted(item['date'][:10] for item in attributes.get('dates', []) or []
                           if isinstance(item, dict) and item.get('dateType') == 'Submitted'
                           and isinstance(item.get('date'), str) and re.match(r'\d{4}-\d{2}-\d{2}', item['date']))
        if not (title and abstracts and published and _publication_supported(published[0], cutoff or date.min)):
            continue
        windows = [abstract[max(0, found.start() - 55):found.end() + 135]
                   for abstract in abstracts for found in dataset.finditer(abstract)]
        scores = max((max(len(re.findall(r'\b\d+(?:\.\d+)?\s*%', window)),
                          sum(bool(raw_score.match(window, found.end())) for found in metric.finditer(window)))
                      for window in windows if metric.search(window)), default=0)
        if not scores:
            continue
        leads.append((min(scores, 3), published[0], identifier, title, abstracts[0]))
    return [(identifier, title, published, abstract)
            for _, published, identifier, title, abstract in sorted(leads, reverse=True)[:_DISCOVERY_LIMIT]]
