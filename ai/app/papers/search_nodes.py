"""Search scholarly sources by confirmed profile or explicit paper identifiers."""

import asyncio
import json
import re
from itertools import zip_longest
from typing import TypedDict

from langsmith import tracing_context
from pydantic import ValidationError

from ..core.llm.factory import create_chat_model
from ..core.paper_identity import source_identifier, title_key
from .openalex_client import OpenAlexClient
from .schemas import PaperMetadata, ProfileSearchRequest, ScopePlan, SourceRequest
from .semantic_scholar_client import SemanticScholarClient
from .services import UpstreamFailure, decide

_scholar = SemanticScholarClient()


class ProfileSearchState(TypedDict, total=False):
    request: ProfileSearchRequest
    queries: list[str]
    papers: list[PaperMetadata]


async def plan_search(state: ProfileSearchState):
    request = state['request']
    profile = {'query': request.query, 'originalIdea': request.original_idea, 'fields': request.fields}
    scopes = await search_profiles(profile, for_metadata=True)
    return {'queries': list(dict.fromkeys(scope['query'] for scope in scopes))}


async def retrieve_papers(state: ProfileSearchState):
    request = state['request']
    batches = await asyncio.gather(*(
        _scholar.search(query, request.limit, 1, from_publication_date=request.cutoff)
        for query in state['queries']
    ), return_exceptions=True)
    successful = [batch for batch in batches if isinstance(batch, list)]
    if not successful:
        raise batches[0]
    papers = {}
    for layer in zip_longest(*successful):
        for paper in layer:
            if paper is not None:
                papers.setdefault(paper.external_id, paper)
    return {'papers': list(papers.values())[:request.limit]}


async def discover(request: SourceRequest):
    """Resolve a paper, its citations or references, or explicit recommendation seeds."""
    client = OpenAlexClient() if request.provider == "openalex" else SemanticScholarClient()
    if request.action == "recommend_papers":
        return await client.recommend(request.positive_ids, request.negative_ids, request.limit)
    identifier = source_identifier(request.provider, request.external_id)
    if request.action == "get_paper_details":
        paper = await client.get(identifier)
        return [paper] if paper else []
    return await client.related(identifier, request.relation, request.limit)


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
        '"scopes":[{"topic":"","request":"","survey":true}], "literature_query":null}.'
        + (' For single and joint requests, set literature_query to a concise English Semantic Scholar keyword '
           'query. Keep all concepts that must be satisfied together, use the confirmed scope, and do not emit '
           'Boolean operators. For ambiguous requests leave it null.' if for_metadata else ''),
        profile, model='cx/gpt-6.2-sol', tokens=1000, timeout=14,
    )
    if profiles := _scope_profiles(profile, data, from_model=True):
        if for_metadata and profiles[0].get('scope_relation') in {'single', 'joint'}:
            if query := ScopePlan.model_validate(data).literature_query:
                profiles[0]['query'] = query
        return profiles
    if _SURVEY_REQUEST.search(profile.get('originalIdea') or profile.get('query', '')):
        return [{**profile, 'survey': True}]
    return [profile]
