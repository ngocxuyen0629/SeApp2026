"""Search scholarly sources by confirmed profile or explicit paper identifiers."""

import asyncio
import json
import logging
import re
from itertools import zip_longest
from typing import TypedDict

import httpx
from langsmith import tracing_context
from pydantic import ValidationError

from ..core.config import settings
from ..core.llm.factory import create_chat_model
from ..core.paper_identity import normalize_doi, title_key
from .openalex_client import OpenAlexClient
from .query_attempts import AttemptLog, attempt_log
from .schemas import PaperMetadata, ProfileSearchRequest, QueryAttempt, ScopePlan
from .semantic_scholar_client import SemanticScholarClient
from .services import UpstreamFailure, decide

_scholar = SemanticScholarClient()
_openalex = OpenAlexClient(timeout=12)
log = logging.getLogger(__name__)


class ProfileSearchState(TypedDict, total=False):
    request: ProfileSearchRequest
    queries: list[str]
    fallback_query: str | None
    title_lookup: bool
    papers: list[PaperMetadata]
    attempts: list[QueryAttempt]
    include_attempts: bool


class SearchesFailed(Exception):
    def __init__(self, attempts: list[QueryAttempt]):
        super().__init__("The literature sources are unavailable")
        self.attempts = attempts


async def plan_search(state: ProfileSearchState):
    request = state['request']
    if request.queries:
        return {'queries': request.queries, 'title_lookup': request.title_lookup and len(request.queries) == 1}
    profile = {'query': request.query, 'originalIdea': request.original_idea, 'fields': request.fields}
    scopes = await search_profiles(profile, for_metadata=True)
    queries = list(dict.fromkeys(scope['query'] for scope in scopes))
    return {'queries': queries,
            'fallback_query': request.query if len(scopes) == 1 and request.query not in queries else None,
            'title_lookup': len(scopes) == 1 and scopes[0].get('title_lookup', False)}


async def retrieve_papers(state: ProfileSearchState):
    request = state['request']
    logs = [AttemptLog(index=i) for i in range(len(state['queries']))]

    async def search_one(query, log):
        token = attempt_log.set(log)
        try:
            return await _search_query(
                query, request, original_query=state.get('fallback_query'),
                title_lookup=state.get('title_lookup', False),
            )
        finally:
            attempt_log.reset(token)

    batches = await asyncio.gather(*(search_one(query, log)
                                     for query, log in zip(state['queries'], logs, strict=True)),
                                   return_exceptions=True)
    successful = [batch for batch in batches if isinstance(batch, list)]
    attempts = [attempt for log in logs for attempt in log.attempts]
    if not successful:
        if state.get('include_attempts') and attempts and all(isinstance(batch, httpx.HTTPError) for batch in batches):
            raise SearchesFailed(attempts) from batches[0]
        raise batches[0]
    papers = merge_batches(successful, fuse=bool(request.queries) and not request.independent)
    if request.queries and not request.independent and not state.get('title_lookup'):
        papers = await rank_papers_by_scope(papers, request.queries)
    result = {'papers': papers[:request.limit]}
    if state.get('include_attempts'):
        result['attempts'] = attempts
    return result


def merge_batches(batches, *, fuse):
    def identity(paper):
        return normalize_doi(paper.doi) or (paper.source_provider, paper.external_id)

    papers = {}
    for layer in zip_longest(*batches):
        for paper in layer:
            if paper is not None:
                papers.setdefault(identity(paper), paper)
    if not fuse or len(batches) <= 1:
        return list(papers.values())
    ranks = {}
    for batch in batches:
        seen = set()
        for rank, paper in enumerate(batch, start=1):
            key = identity(paper)
            if key not in seen:
                ranks[key] = ranks.get(key, 0) + 1 / (60 + rank)
                seen.add(key)
    first_seen = {}
    for batch in batches:
        for paper in batch:
            first_seen.setdefault(identity(paper), len(first_seen))
    return [papers[key] for key in sorted(papers, key=lambda key: (-ranks[key], first_seen[key]))]


async def rank_papers_by_scope(papers: list[PaperMetadata], queries: list[str]) -> list[PaperMetadata]:
    """Check that papers cover the combined research scope before returning them."""
    if not papers or not settings.llm_base_url or not settings.llm_api_key:
        return papers
    data = await _json(
        'Screen academic search results using their titles and abstracts. The first query gives the primary '
        'research scope. Later queries offer alternate terminology or related approaches within that scope. '
        'Identify the essential concepts and their relationship from the primary query. For every paper assign '
        'direct if it substantively studies all essential concepts together in the requested relationship; '
        'related if the title or abstract shows all essential concepts in the same paper but the relationship is less central; '
        'partial if any essential concept is missing, incidental, or unsupported, or the paper is outside the scope. '
        'Sharing keywords, using a general-purpose probability score, or mentioning an application as future work '
        'does not establish the required relationship. Use only the supplied title and abstract as evidence. '
        'Return {"assessments":[{"index":0,"match":"direct|related|partial"}]}, with each input index exactly once.',
        {
            'queries': queries,
            'papers': [
                {'index': index, 'title': (paper.title or '')[:350], 'abstract': (paper.abstract_text or '')[:1100]}
                for index, paper in enumerate(papers)
            ],
        },
        model=settings.m3_llm_model, tokens=2000, timeout=24,
    )
    grades = {'direct': 0, 'related': 1, 'partial': 2}
    assessments = data.get('assessments')
    if not isinstance(assessments, list):
        return papers
    rank = {}
    for entry in assessments:
        if not isinstance(entry, dict):
            return papers
        index, match = entry.get('index'), entry.get('match')
        if (type(index) is not int or not 0 <= index < len(papers) or index in rank
                or not isinstance(match, str) or match not in grades):
            return papers
        rank[index] = grades[match]
    if len(rank) != len(papers):
        return papers
    return [papers[index] for index in sorted(range(len(papers)), key=rank.__getitem__) if rank[index] < grades['partial']]


async def _search_query(query, request, *, original_query, title_lookup=False):
    scholar_error = None
    papers = []
    target = title_key(query) if title_lookup else ''
    search_args = (request.limit, 1)
    cutoff = request.cutoff
    try:
        papers = await _scholar.search(query, *search_args, from_publication_date=cutoff)
        # Try the confirmed wording before switching sources if the model rewrite was too narrow.
        if not target and not papers and original_query:
            query = original_query
            papers = await _scholar.search(query, *search_args, from_publication_date=cutoff)
        if papers and (not target or any(title_key(paper.title) == target for paper in papers)):
            return papers
    except httpx.HTTPError as exc:
        if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code not in {429, 500, 502, 503, 504}:
            raise
        scholar_error = exc
    log.info("Using OpenAlex after Semantic Scholar: %s",
             type(scholar_error).__name__ if scholar_error else "no exact title match" if papers else "no results")
    try:
        fallback = await _openalex.search(query, *search_args, from_publication_date=cutoff)
    except httpx.HTTPError as fallback_error:
        if scholar_error:
            raise scholar_error from fallback_error
        return papers
    if papers and not any(title_key(paper.title) == target for paper in fallback):
        return papers
    return fallback


_SURVEY_REQUEST = re.compile(r'\b(?:survey|overview|landscape|khảo sát|tổng quan|tìm hiểu các benchmark)\b', re.I)


async def _json(prompt, data, *, model, tokens, timeout):
    try:
        with tracing_context(enabled=False):
            async with asyncio.timeout(timeout):
                chat = create_chat_model(model=model, max_tokens=tokens, timeout=timeout)
                return await decide(chat, prompt, data)
    except (TimeoutError, UpstreamFailure, ValueError):
        return {}


def _scope_profiles(profile, data, *, from_model=False):
    try:
        plan = ScopePlan.model_validate(data)
    except ValidationError:
        return None
    if plan.relation != 'independent':
        return [{**profile, 'survey': plan.survey and plan.relation != 'ambiguous', 'scope_relation': plan.relation}]

    topics = [title_key(scope.topic) for scope in plan.scopes]
    source = title_key(' '.join((profile.get('query', ''), profile.get('originalIdea', ''),
                                json.dumps(profile.get('fields', {}), ensure_ascii=False))))
    if (len(topics) < 2 or not all(topics) or len(set(topics)) != len(topics)
            or any(topic not in title_key(scope.request) or (from_model and topic not in source)
                   for scope, topic in zip(plan.scopes, topics, strict=True))):
        return None
    def apply_scope(scope, topic):
        other_topics = set(topics) - {topic}

        def applies(value):
            text = title_key(json.dumps(value, ensure_ascii=False))
            return topic in text or not any(other in text for other in other_topics)

        fields = {
            key: [item for item in value if applies(item)] if isinstance(value, list) else value
            for key, value in profile.get('fields', {}).items()
            if key not in {'search_scopes', 'topic'} and (isinstance(value, list) or applies(value))
        }
        fields['topic'] = scope.topic.strip()
        return {'query': scope.request, 'originalIdea': scope.request, 'fields': fields,
                'search_scope': fields['topic'], 'survey': scope.survey, 'scope_relation': plan.relation}

    return [apply_scope(scope, topic) for scope, topic in zip(plan.scopes, topics, strict=True)]


async def search_profiles(profile, *, for_metadata=False):
    stored = profile.get('fields', {}).get('search_scopes')
    if isinstance(stored, dict) and 'value' in stored:
        stored = stored['value']
    if stored and (profiles := _scope_profiles(profile, stored)):
        return profiles
    data = await _json(
        'Route a request for benchmark and paper discovery. Classify it as single (one topic), joint (one benchmark '
        'must satisfy the combination), independent (the user wants a separate set of results for each topic), or '
        'ambiguous (the relationship cannot be inferred). Coordinated words for modalities, metrics, methods or '
        'constraints on a task are not independent topics. For example, evaluating decision-making in LLM agents '
        'or reasoning jointly over audio and video is joint, while surveying agentic AI and decision models '
        'separately is independent. Explicit scope in the confirmed profile takes priority. Default survey to true '
        'when the user wants benchmark discovery across a field or capability and has not fixed the evaluation. '
        'Use false when they specify a benchmark, split, or precise evaluation protocol. For independent requests only, '
        'return two or three distinct topics in user order, copying each label from the input. Write a standalone '
        'request for each topic with that exact label, retaining the applicable shared and topic-specific constraints, '
        'including dates, splits, metrics and exclusions. Do not invent requirements or a benchmark. '
        'Schema {"relation":"single|joint|independent|ambiguous","survey":true,'
         '"scopes":[{"topic":"","request":"","survey":true}], "literature_query":null'
         + (', "literature_query_is_title":false' if for_metadata else '')
         + '}.'
         + (' For single and joint requests, set literature_query for scholarly search. If the request explicitly '
            'names the full title of a single paper to find, copy only the title, without author names or task wording. '
            'Set literature_query_is_title to true only in that case. '
            'Otherwise, use concise English keywords, keeping all concepts that must be satisfied together and using '
            'the confirmed scope. Do not emit Boolean operators. For ambiguous requests leave it null.' if for_metadata else ''),
        profile, model=settings.m3_llm_model, tokens=1000, timeout=14,
    )
    if profiles := _scope_profiles(profile, data, from_model=True):
        if for_metadata and profiles[0].get('scope_relation') in {'single', 'joint'}:
            plan = ScopePlan.model_validate(data)
            if query := plan.literature_query:
                profiles[0]['query'] = query
                if plan.literature_query_is_title and (title := title_key(query)):
                    profiles[0]['title_lookup'] = any(
                        title in title_key(profile.get(field, '')) for field in ('query', 'originalIdea')
                    )
        return profiles
    if _SURVEY_REQUEST.search(profile.get('originalIdea') or profile.get('query', '')):
        return [{**profile, 'survey': True}]
    return [profile]
