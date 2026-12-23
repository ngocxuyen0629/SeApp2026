"""Find task-matched benchmarks using Tavily results and an LLM."""

import asyncio
import logging
import re
from typing import TypedDict

import httpx
from langgraph.runtime import Runtime
from processed_pdf.open_access import public_web_url

from ..core.config import settings
from ..core.llm.factory import create_chat_model
from ..core.paper_identity import arxiv_id, normalize_doi, title_key
from .openalex_client import OpenAlexClient, reconstruct_abstract
from .origin_evidence import choose_origins
from .schemas import BenchmarkOrigin, ProfileBenchmarkEvidence, ProfileBenchmarkQuote, ProfileBenchmarkSuggestion
from .semantic_scholar_client import SemanticScholarClient
from .services import UpstreamFailure, decide as _decide, search as _search


log = logging.getLogger(__name__)
_openalex = OpenAlexClient(timeout=5)
_scholar = SemanticScholarClient(timeout=6)
_PAPER_DOMAINS = ('arxiv.org', 'openreview.net', 'aclanthology.org', 'openaccess.thecvf.com',
                  'proceedings.mlr.press', 'proceedings.neurips.cc', 'dl.acm.org', 'ieeexplore.ieee.org',
                  'link.springer.com', 'isca-archive.org', 'papers.nips.cc', 'jmlr.org')


def flatten(text):
    return ' '.join(text.split())


class BenchmarkSuggestionState(TypedDict, total=False):
    profile: dict[str, str]
    query: str
    search_query: str | None
    planned: bool
    results: list[dict]
    items: list[ProfileBenchmarkSuggestion]


def prepare_query(state: BenchmarkSuggestionState):
    query = flatten(state.get('search_query') or '')
    if query and not re.search(r'\bbenchmarks?\b', query, re.I):
        query += ' benchmarks'
    if not 5 <= len(query) <= 300 or '://' in query:
        query = ''
    return {'query': query, 'planned': False}


async def plan_query(state: BenchmarkSuggestionState, runtime: Runtime[float]):
    async with asyncio.timeout_at(runtime.context):
        plan = await _decide(
            create_chat_model(model=settings.m3_llm_model, max_tokens=1000, timeout=20),
            'Write a concise English web query to find benchmarks for the confirmed task and environment. '
            'Keep any benchmark explicitly requested by the user. Return {query}.', state['profile'], retry=True,
        )
    query = plan.get('query')
    if not isinstance(query, str) or not 5 <= len(query.strip()) <= 300 or '://' in query:
        raise UpstreamFailure('Benchmark model produced an invalid query')
    return {'query': query.strip(), 'planned': True}


async def find_sources(state: BenchmarkSuggestionState, runtime: Runtime[float]):
    async with asyncio.timeout_at(runtime.context):
        hits = await _search(state['query'])
    return {'results': [row for row in hits if public_web_url(row['url'])]}


async def select_benchmarks(state: BenchmarkSuggestionState, runtime: Runtime[float]):
    results = state['results']
    async with asyncio.timeout_at(runtime.context):
        result = await _decide(
            create_chat_model(model=settings.m3_llm_model, max_tokens=2000, timeout=40),
            'Select benchmarks or evaluation datasets that match the confirmed task and environment. '
            'Exclude tools, training-only data, and unrelated tasks. Prefer original or official sources when '
            'available, but a relevant credible source is enough. Return {benchmarks: [{name, source, quote, '
            'reason}]}, using the zero-based source index and a verbatim quote from its title or snippet that '
            'supports the benchmark and task. Explain the fit briefly in English. '
            'Copy each name verbatim as a single contiguous span from the cited title or snippet. '
            'Use the shortest unambiguous benchmark name as written there, preserving spelling, punctuation and version. '
            'Do not expand abbreviations, append aliases in parentheses or add task descriptions. '
            'Keep the quote verbatim from the same source.',
            {'profile': state['profile'], 'results': results}, retry=True,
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


async def verify_origins(state: BenchmarkSuggestionState, runtime: Runtime[float]):
    items = [item.model_copy(deep=True) for item in state['items']]
    remaining = max(0, runtime.context - asyncio.get_running_loop().time())
    try:
        async with asyncio.timeout(min(42, remaining)):
            await _find_origins(items)
            await asyncio.gather(*(_attach_openalex_id(item.origin) for item in items
                                   if item.origin and not item.origin.openalexId))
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


async def _predict_title(item):
    try:
        result = await _decide(
            create_chat_model(model=settings.m3_llm_model, max_tokens=450, timeout=25),
            'Suggest a search lead for the original scholarly paper introducing the exact dataset or benchmark, '
            'not a variant or a paper using it. Use the context only for disambiguation. Return {title} with the '
            'exact original paper title if known, otherwise an empty string. This is only a search hint.',
            {'name': item.name, 'context': item.reason}, can_fallback=False,
        )
    except UpstreamFailure:
        return ''
    title = result.get('title')
    return flatten(title.replace('"', '')) if isinstance(title, str) and len(title) <= 450 else ''


async def _openalex_candidates(item):
    title = await _predict_title(item)
    hits = []
    try:
        response = await OpenAlexClient(timeout=15).search_upstream({
            'search': title or item.name, 'per_page': 5, 'select': 'id,display_name,abstract_inverted_index',
        })
        response.raise_for_status()
        for work in response.json()['results'][:5]:
            url = work.get('id') or ''
            if not isinstance(url, str) or not re.fullmatch(r'https://openalex\.org/W[0-9]+', url):
                continue
            abstract = reconstruct_abstract(work.get('abstract_inverted_index')) or ''
            if isinstance(work.get('display_name'), str):
                hits.append({'url': url, 'openalexId': url.rsplit('/', 1)[1],
                             'title': work['display_name'][:1600], 'content': abstract[:1600]})
    except (httpx.HTTPError, KeyError, ValueError, TypeError, AttributeError) as exc:
        log.info('Origin search unavailable: %s', type(exc).__name__)
    return title, hits


async def _fallback_hits(term):
    try:
        hits = await _search(f'"{term}"', domains=_PAPER_DOMAINS)
    except UpstreamFailure:
        return []
    return [hit for hit in hits if isinstance(hit.get('url'), str) and len(hit['url']) <= 1000
            and public_web_url(hit['url']) and isinstance(hit.get('title'), str)
            and isinstance(hit.get('content'), str)]


async def _find_origins(items):
    if not settings.cloudflare_account_id or not settings.cloudflare_api_token:
        log.warning('Skipping benchmark origin verification because Clef is not configured')
        return
    candidates = await asyncio.gather(*(_openalex_candidates(item) for item in items))
    await choose_origins([(item, hits) for item, (_, hits) in zip(items, candidates, strict=True)])
    missing = [(item, title or item.name) for item, (title, _) in zip(items, candidates, strict=True)
               if not item.origin]
    if missing:
        batches = await asyncio.gather(*(_fallback_hits(term) for _, term in missing))
        await choose_origins([(item, hits) for (item, _), hits in zip(missing, batches, strict=True)])
