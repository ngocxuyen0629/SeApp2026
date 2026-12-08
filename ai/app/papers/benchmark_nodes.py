"""Find task-matched benchmarks using Tavily results and an LLM."""

import asyncio
import logging
import re
from typing import TypedDict

import httpx
from openai import APIConnectionError, APIStatusError
from processed_pdf.open_access import public_web_url

from ..core.config import settings
from ..core.llm.factory import create_chat_model
from ..core.paper_identity import arxiv_id, benchmark_pattern, normalize_doi, title_key
from .openalex_client import OpenAlexClient
from .schemas import BenchmarkOrigin, ProfileBenchmarkEvidence, ProfileBenchmarkQuote, ProfileBenchmarkSuggestion
from .semantic_scholar_client import SemanticScholarClient
from .services import UpstreamFailure, decide as _decide, search as _search


log = logging.getLogger(__name__)
_openalex = OpenAlexClient(timeout=5)
_scholar = SemanticScholarClient(timeout=6)
_ORIGIN_FALLBACK_MODEL = 'cx/gpt-6.2-sol'
_PAPER_DOMAINS = ('arxiv.org', 'openreview.net', 'aclanthology.org', 'openaccess.thecvf.com',
                  'proceedings.mlr.press', 'proceedings.neurips.cc', 'dl.acm.org', 'ieeexplore.ieee.org')


def flatten(text):
    return ' '.join(text.split())


async def _model_step(model, phase, prompt, data):
    try:
        return await _decide(model, prompt, data)
    except UpstreamFailure as exc:
        cause = exc.__cause__
        if not isinstance(cause, APIConnectionError) and not (
            isinstance(cause, APIStatusError) and cause.status_code in {502, 503, 504}
        ):
            raise
        log.warning('Benchmark discovery: retrying %s after %s', phase, type(cause).__name__)
        await asyncio.sleep(0.5)
        return await _decide(model, prompt, data)


class BenchmarkSuggestionState(TypedDict, total=False):
    profile: dict[str, str]
    deadline: float
    query: str
    results: list[dict]
    items: list[ProfileBenchmarkSuggestion]


async def plan_query(state: BenchmarkSuggestionState):
    async with asyncio.timeout_at(state['deadline']):
        plan = await _model_step(
            create_chat_model(model=settings.m3_llm_model, max_tokens=1000, timeout=20), 'query generation',
            'Write a concise English web query to find benchmarks for the confirmed task and environment. '
            'Keep any benchmark explicitly requested by the user. Return {query}.', state['profile'],
        )
    query = plan.get('query')
    if not isinstance(query, str) or not 5 <= len(query.strip()) <= 300 or '://' in query:
        raise UpstreamFailure('Benchmark model produced an invalid query')
    return {'query': query.strip()}


async def find_sources(state: BenchmarkSuggestionState):
    async with asyncio.timeout_at(state['deadline']):
        hits = await _search(state['query'])
    return {'results': [row for row in hits if public_web_url(row['url'])]}


async def select_benchmarks(state: BenchmarkSuggestionState):
    results = state['results']
    async with asyncio.timeout_at(state['deadline']):
        result = await _model_step(
            create_chat_model(model=settings.m3_llm_model, max_tokens=2000, timeout=40), 'benchmark selection',
            'Select benchmarks or evaluation datasets that match the confirmed task and environment. '
            'Exclude tools, training-only data, and unrelated tasks. Prefer original or official sources when '
            'available, but a relevant credible source is enough. Return {benchmarks: [{name, source, quote, '
            'reason}]}, using the zero-based source index and a verbatim quote from its title or snippet that '
            'supports the benchmark and task. Explain the fit briefly in English.',
            {'profile': state['profile'], 'results': results},
        )
    entries = result.get('benchmarks')
    if not isinstance(entries, list):
        raise UpstreamFailure('Benchmark model produced an invalid benchmark list')
    suggestions = {}
    for item in entries:
        if not isinstance(item, dict):
            continue
        name, index, quote, reason = (item.get(key) for key in ('name', 'source', 'quote', 'reason'))
        if (type(index) is not int or not 0 <= index < len(results)
                or not all(isinstance(value, str) and value.strip() for value in (name, quote, reason))):
            continue
        name, quote = flatten(name), flatten(quote)
        source = results[index]
        if not (2 <= len(name) <= 100 and len(quote) >= 8 and name.casefold() in
                flatten(f'{source["title"]} {source["content"]}').casefold()
                and any(quote in flatten(source[key]) for key in ('title', 'content'))):
            continue
        suggestions.setdefault(name.casefold(), ProfileBenchmarkSuggestion(
            name=name, originalPaperUrl=source['url'], reason=reason.strip()[:600],
            evidence=ProfileBenchmarkEvidence(task=ProfileBenchmarkQuote(url=source['url'], quote=quote)),
        ))
    return {'items': list(suggestions.values())[:8]}


async def verify_origins(state: BenchmarkSuggestionState):
    items = [item.model_copy(deep=True) for item in state['items']]
    remaining = max(0, state['deadline'] - asyncio.get_running_loop().time())
    try:
        async with asyncio.timeout(min(42, remaining)):
            await _find_origins(items)
            await asyncio.gather(*(_attach_openalex_id(item.origin) for item in items if item.origin))
    except (TimeoutError, UpstreamFailure) as exc:
        log.info('Benchmark origin lookup incomplete: %s', type(exc).__name__)
    return {'items': items}


async def _attach_openalex_id(origin: BenchmarkOrigin):
    identifier = arxiv_id(origin.url)
    parsed = public_web_url(origin.url)
    doi = normalize_doi(origin.url) if parsed and parsed.host == 'doi.org' else None
    try:
        if identifier and not doi:
            doi = '10.48550/arXiv.' + re.sub(r'v\d+$', '', identifier, flags=re.I)
        paper = await _openalex.get(f'doi:{doi}') if doi else None
        if paper is None or title_key(paper.title or '') != title_key(origin.title):
            path = f'/graph/v1/paper/ARXIV:{identifier}' if identifier else '/graph/v1/paper/search/match'
            params = {'fields': 'title,externalIds'}
            if not identifier:
                params['query'] = origin.title
            async with httpx.AsyncClient(timeout=6, trust_env=False) as client:
                response = await _scholar.request(client, path, params=params)
                response.raise_for_status()
                match = response.json()
            if not identifier:
                matches = match.get('data') or []
                if len(matches) != 1:
                    return
                match = matches[0]
            if title_key(match.get('title') or '') != title_key(origin.title):
                return
            fallback = (match.get('externalIds') or {}).get('DOI')
            if fallback and fallback.casefold() != (doi or '').casefold():
                paper = await _openalex.get(f'doi:{fallback}')
        if paper and title_key(paper.title or '') == title_key(origin.title):
            origin.openalexId = paper.external_id
    except (httpx.HTTPError, ValueError):
        return


async def _find_origins(items):
    async def find(item):
        name = benchmark_pattern(item.name)
        introducing = re.compile(
            rf'\b(?:we|this (?:paper|work))\s+(?:introduce|present|propose)\b[^.!?]{{0,75}}'
            rf'{name.pattern}(?!\s+(?:v?\d+(?:\.\d+)?|plus)\b)',
            re.I,
        )
        sources = {}
        for query in (f'"{item.name}" benchmark original paper', f'"we introduce {item.name}" benchmark'):
            try:
                hits = await _search(query, domains=_PAPER_DOMAINS)
            except UpstreamFailure:
                continue
            matches = {}
            for hit in hits:
                if not public_web_url(hit['url']):
                    continue
                sources[hit['url']] = hit
                if introducing.search(flatten(hit['content'])):
                    title = re.sub(r'^\[[^\]]+\]\s*', '', flatten(hit['title'])).split(' | ', 1)[0][:450]
                    if len(title) >= 2 and not title.endswith('...'):
                        matches.setdefault(title.casefold(), BenchmarkOrigin(title=title, url=hit['url']))
            if len(matches) == 1:
                item.origin = next(iter(matches.values()))
                break
        return list(sources.values())

    sources = await asyncio.gather(*(find(item) for item in items))
    pending = [(item, batch) for item, batch in zip(items, sources, strict=True) if batch and not item.origin]
    for model in dict.fromkeys((settings.m3_llm_model or settings.llm_model, _ORIGIN_FALLBACK_MODEL)):
        if not pending:
            break
        try:
            await _infer_origins(pending, model)
        except UpstreamFailure as exc:
            log.info('Benchmark origin inference failed for %s: %s', model, type(exc).__name__)
        pending = [(item, batch) for item, batch in pending if not item.origin]


async def _infer_origins(pending, model):
    decision = await _decide(
        create_chat_model(model=model, max_tokens=1500, timeout=18),
        'Identify the original scholarly publication that introduced each exact benchmark. A leaderboard, '
        'official website, survey, or paper that merely uses or cites it is not the original publication. '
        'Use only sources in the corresponding group. Return {origins: [{benchmark, source, title, quote}]}, '
        'where the integers are zero-based group and source indices. Copy the scholarly paper title from the '
        'source title and a verbatim snippet establishing that this paper introduces the benchmark. Omit unsure matches.',
        [{'name': item.name, 'sources': batch} for item, batch in pending],
    )
    origins = decision.get('origins')
    if not isinstance(origins, list):
        return
    for origin in origins:
        if not isinstance(origin, dict):
            continue
        index, source = origin.get('benchmark'), origin.get('source')
        if type(index) is int and 0 <= index < len(pending) and type(source) is int:
            item, sources = pending[index]
            if item.origin or not 0 <= source < len(sources):
                continue
            hit = sources[source]
            title, quote = origin.get('title'), origin.get('quote')
            if not isinstance(title, str) or not isinstance(quote, str):
                continue
            title, quote = flatten(title), flatten(quote)
            if (2 <= len(title) <= 450 and title.casefold() in flatten(hit['title']).casefold()
                    and len(quote) >= 8 and quote in flatten(hit['content'])):
                item.origin = BenchmarkOrigin(title=title, url=hit['url'])
