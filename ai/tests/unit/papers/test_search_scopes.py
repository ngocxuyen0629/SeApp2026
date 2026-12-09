import asyncio
from datetime import date

import pytest

from app.papers import search_nodes as models
from app.papers.schemas import PaperMetadata, ProfileSearchRequest


@pytest.mark.parametrize('relation,answer_topics,expected', [
    ('independent', ['Agentic AI', 'Decision Models'], ['Agentic AI', 'Decision Models']),
    ('joint', ['Agentic AI', 'Decision Models'], [None]),
    ('single', ['Agentic AI'], [None]),
    ('ambiguous', ['Agentic AI', 'Decision Models'], [None]),
    ('independent', ['Agentic AI', 'Invented topic'], [None]),
    ('independent', ['Agentic AI', 'Agentic AI'], [None]),
    (None, [], [None]),
])
def test_scope_resolver_checks_independence_and_keeps_original_on_uncertainty(monkeypatch, relation, answer_topics, expected):
    async def classify(prompt, profile, **options):
        return {'relation': relation, 'survey': True, 'scopes': [
            {'topic': topic, 'request': f'Find recent papers on {topic}.'} for topic in answer_topics
        ]}

    monkeypatch.setattr(models, '_json', classify)
    profile = {'query': 'Benchmarks for Agentic AI and Decision Models',
               'originalIdea': 'Tìm benchmark và paper gần đây cho Agentic AI và Decision Models.', 'fields': {}}
    profiles = asyncio.run(models.search_profiles(profile))
    assert [p.get('search_scope') for p in profiles] == expected
    if expected == [None]:
        assert profiles[0]['originalIdea'] == profile['originalIdea']
    else:
        assert all(other not in p['originalIdea'] for p, other in zip(profiles, reversed(expected), strict=True))


def test_structured_scopes_are_used_without_calling_the_model(monkeypatch):
    async def classify(*args, **kwargs):
        pytest.fail('The saved scopes should take precedence')

    monkeypatch.setattr(models, '_json', classify)
    profile = {'query': 'Explore benchmarks', 'originalIdea': 'Agentic AI and Decision Models',
               'fields': {'search_scopes': {'relation': 'independent', 'survey': True, 'scopes': [
                   {'topic': 'Agentic AI', 'request': 'Agentic AI web benchmarks'},
                   {'topic': 'Decision Models', 'request': 'Decision Models with planning benchmarks'},
               ]}}}
    assert [p['search_scope'] for p in asyncio.run(models.search_profiles(profile))] == ['Agentic AI', 'Decision Models']


def test_scoped_profiles_keep_confirmed_shared_constraints_and_attached_protocols():
    strengths = [
        {'value': 'Exclude proprietary datasets'},
        {'value': 'Agentic AI: use the official test split'},
        {'value': 'Decision Models: require decision accuracy'},
    ]
    profile = {'query': 'Agentic AI and Decision Models', 'fields': {'constraints': strengths}}
    data = {'relation': 'independent', 'scopes': [
        {'topic': topic, 'request': f'Find papers on {topic}.'} for topic in ('Agentic AI', 'Decision Models')
    ]}
    first, second = models._scope_profiles(profile, data, from_model=True)
    assert first['fields']['constraints'] == strengths[:2]
    assert second['fields']['constraints'] == strengths[::2]


def test_timeout_still_uses_survey_mode_for_an_explicit_survey(monkeypatch):
    monkeypatch.setattr(models, '_json', lambda *args, **kwargs: asyncio.sleep(0, {}))
    profile = {'query': 'Khảo sát benchmark cho Agentic AI và Decision Models', 'fields': {}}
    result = asyncio.run(models.search_profiles(profile))
    assert result == [{**profile, 'survey': True}]


@pytest.mark.parametrize('queries,expected', [
    (['narrow rewrite'], ['narrow rewrite', 'confirmed query']),
    (['confirmed query'], ['confirmed query']),
    (['one topic', 'another topic'], ['one topic', 'another topic']),
])
def test_empty_profile_search_only_retries_a_rewritten_single_scope(monkeypatch, queries, expected):
    cutoff = date(2023, 1, 1)
    calls = []
    fallback_calls = []
    paper = PaperMetadata(external_id='paper', source_provider='semanticscholar', title='A result')

    async def search(query, limit, page, *, from_publication_date):
        assert (limit, page, from_publication_date) == (20, 1, cutoff)
        calls.append(query)
        return [paper] if query == 'confirmed query' and len(calls) > 1 else []

    async def fallback(query, limit, page, *, from_publication_date):
        assert (limit, page, from_publication_date) == (20, 1, cutoff)
        fallback_calls.append(query)
        return []

    monkeypatch.setattr(models, 'search_profiles',
                        lambda *args, **kwargs: asyncio.sleep(0, [{'query': query} for query in queries]))
    monkeypatch.setattr(models._scholar, 'search', search)
    monkeypatch.setattr(models._openalex, 'search', fallback)
    request = ProfileSearchRequest(query='confirmed query', original_idea='Study language models', fields={}, cutoff=cutoff, limit=20)

    state = asyncio.run(models.plan_search({'request': request}))
    assert asyncio.run(models.retrieve_papers({'request': request, **state})) == {
        'papers': [paper] if queries == ['narrow rewrite'] else [],
    }
    assert calls == expected
    assert fallback_calls == ([] if queries == ['narrow rewrite'] else queries)


@pytest.mark.parametrize('primary_matches,fallback_matches,declared_title,expected', [
    (False, True, True, 'original'),
    (False, False, True, 'related'),
    (True, True, True, 'primary-original'),
    (False, True, False, 'related'),
])
def test_named_work_lookup_uses_fallback_only_when_primary_lacks_title(
    monkeypatch, primary_matches, fallback_matches, declared_title, expected
):
    title = 'Contrastive Learning of Robust Scene Representations'
    related = PaperMetadata(external_id='related', source_provider='semanticscholar', title='A related paper')
    primary = related.model_copy(update={'external_id': 'primary-original', 'title': title}) if primary_matches else related
    fallback = PaperMetadata(
        external_id='original', source_provider='openalex',
        title='Contrastive Learning of Robust Scene Representations:' if fallback_matches else 'Another paper',
    )
    fallback_queries = []

    async def plan(*args, **kwargs):
        return {'relation': 'single', 'literature_query': title, 'literature_query_is_title': declared_title}

    async def search_openalex(query, *args, **kwargs):
        fallback_queries.append(query)
        return [fallback]

    monkeypatch.setattr(models, '_json', plan)
    monkeypatch.setattr(models._scholar, 'search', lambda *args, **kwargs: asyncio.sleep(0, [primary]))
    monkeypatch.setattr(models._openalex, 'search', search_openalex)
    request = ProfileSearchRequest(query=f'Find {title} by Lee.', limit=5)
    state = asyncio.run(models.plan_search({'request': request}))
    result = asyncio.run(models.retrieve_papers({'request': request, **state}))
    assert result['papers'][0].external_id == expected
    assert fallback_queries == ([title] if declared_title and not primary_matches else [])
