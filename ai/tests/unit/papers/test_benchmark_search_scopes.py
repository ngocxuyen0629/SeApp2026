import asyncio
from datetime import date
from uuid import uuid4

import pytest
from pydantic import SecretStr

from app.papers import benchmark_models as models, benchmark_search as flow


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


@pytest.mark.parametrize('survey,count', [(True, 3), (False, 2)])
def test_broad_survey_reserves_more_benchmark_proposals(monkeypatch, survey, count):
    async def proposals(prompt, profile, *args, **kwargs):
        assert ('distinct capabilities' in prompt) == survey
        return {'benchmarks': [_plan(name).model_dump() for name in ('WebArena', 'GAIA', 'OSWorld')]}

    monkeypatch.setattr(models, '_json', proposals)
    assert len(asyncio.run(models.propose({'survey': survey}))) == count


def test_broad_search_keeps_multiple_alternate_proposals_for_origin_verification(monkeypatch):
    alternate = [_plan(name) for name in ('WebArena', 'GAIA', 'OSWorld')]
    monkeypatch.setattr(models, 'propose', lambda *args, **kwargs: asyncio.sleep(0, alternate))
    output = asyncio.run(flow.catalog.expand_proposals(None, models.ProposalFailure.TIMEOUT, {'survey': True}))
    assert output == alternate


def _plan(name):
    return models.BenchmarkPlan(name=name, seed_title=f'Original {name}', task=name, terms=[name], metrics=['accuracy'])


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


def test_duplicate_paper_does_not_take_a_ranked_slot_from_an_independent_scope():
    def rows(*names):
        return [flow.row_from({'paperId': name, 'title': f'Study {name}'}) for name in names]

    groups = [
        (_plan('AgentBench'), {'search_scope': 'Agents', 'verified': rows('shared', 'agents')}),
        (_plan('D4RL'), {'search_scope': 'Decisions', 'verified': rows('shared', 'decisions')}),
    ]
    assert flow._result(groups, limit=2).ranked == ['shared', 'decisions']


@pytest.mark.parametrize(('text', 'expected'), [
    ('Papers published since 1999.', date(1999, 1, 1)),
    ('Papers published after 1999.', date(2000, 1, 1)),
    ('Papers published after 9999.', date.max),
])
def test_scope_start_dates_accepts_earlier_publication_years(text, expected):
    assert flow._scope_start_dates(text) == [expected]


def test_each_scope_gets_discovery_and_can_finish_while_a_peer_fails(monkeypatch):
    first_started = asyncio.Event()
    second_discovered = asyncio.Event()
    attempted, searched = [], []

    async def scopes(profile):
        return [
            {**profile, 'search_scope': 'Agents', 'survey': True, 'query': 'Find papers on Agents since 2025.'},
            {**profile, 'search_scope': 'Planning', 'survey': True, 'query': 'Find papers on Planning across all years.'},
        ]

    async def discover(profile):
        scope = profile['search_scope']
        attempted.append(scope)
        if scope == 'Planning':
            await first_started.wait()
            second_discovered.set()
            return [_plan('Planning A')]
        return [_plan('Agents A'), _plan('Agents B')]

    async def seed(client, plan, profile):
        return flow.row_from({'paperId': f'origin-{plan.name}', 'title': plan.seed_title})

    async def search(client, plan, seed, profile, cutoff, state, *, pdf_client):
        assert cutoff == (date(2025, 1, 1) if profile['search_scope'] == 'Agents' else None)
        searched.append((profile['search_scope'], plan.name))
        if plan.name == 'Agents A':
            first_started.set()
            await second_discovered.wait()
            raise RuntimeError('one provider failed')
        row = flow.row_from({'paperId': plan.name, 'title': f'Result using {plan.name}'})
        state.update(candidates=[row], verified=[row])

    monkeypatch.setattr(models, 'search_profiles', scopes)
    monkeypatch.setattr(models, 'propose', discover)
    monkeypatch.setattr(flow.catalog, 'expand_proposals', lambda client, plans, profile: asyncio.sleep(0, plans))
    monkeypatch.setattr(flow, 'seed_for', seed)
    monkeypatch.setattr(flow, '_group', search)
    monkeypatch.setattr(flow, '_search_sota', lambda *_: asyncio.sleep(0))
    workflow = flow._workflow(None, None, None, [])

    async def run():
        return await asyncio.wait_for(workflow.ainvoke({
            'query': 'explore both fields', 'profileFromPublicationDate': '2025-01-01',
        }), 2)

    response = flow.BenchmarkSearchResult.model_validate(asyncio.run(run()))
    assert set(attempted) == {'Agents', 'Planning'}
    assert set(searched) == {('Agents', 'Agents A'), ('Agents', 'Agents B'), ('Planning', 'Planning A')}
    assert response.ranked == ['Agents B', 'Planning A']


def test_retry_resumes_a_failed_scope_without_repeating_the_completed_scope(tmp_path, monkeypatch):
    attempts = []

    async def discover(profile):
        name = profile['search_scope']
        attempts.append(name)
        if name == 'Planning' and attempts.count(name) == 1:
            raise RuntimeError('temporary discovery error')
        return [_plan(name)]

    async def search(client, plan, seed, profile, cutoff, state, *, pdf_client):
        row = flow.row_from({'paperId': plan.name, 'title': f'Result using {plan.name}'})
        state.update(candidates=[row], verified=[row])

    def scopes(profile):
        return [{**profile, 'search_scope': name} for name in ('Agents', 'Planning')]

    monkeypatch.setattr(flow.settings, 'cloudflare_account_id', 'fixture')
    monkeypatch.setattr(flow.settings, 'cloudflare_api_token', SecretStr('fixture'))
    monkeypatch.setattr(flow.settings, 'm3_checkpoint_dir', tmp_path)
    monkeypatch.setattr(models, 'search_profiles', lambda profile: asyncio.sleep(0, scopes(profile)))
    monkeypatch.setattr(models, 'propose', discover)
    monkeypatch.setattr(flow.catalog, 'expand_proposals', lambda client, plans, profile: asyncio.sleep(0, plans))
    monkeypatch.setattr(flow, 'seed_for', lambda client, plan, profile: asyncio.sleep(0, flow.row_from({
        'paperId': f'origin-{plan.name}', 'title': plan.seed_title,
    })))
    monkeypatch.setattr(flow, '_group', search)
    monkeypatch.setattr(flow, '_search_sota', lambda *_: asyncio.sleep(0))
    request = flow.BenchmarkSearchRequest(query='explore both fields', runId=uuid4())

    assert asyncio.run(flow.benchmark_search(request)).ranked == ['Agents']
    assert asyncio.run(flow.benchmark_search(request)).ranked == ['Agents', 'Planning']
    assert attempts.count('Agents') == 1 and attempts.count('Planning') == 2
