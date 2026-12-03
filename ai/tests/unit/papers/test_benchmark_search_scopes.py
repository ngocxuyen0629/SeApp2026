import asyncio
from contextlib import aclosing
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


def test_legacy_understand_keeps_agent_and_system_one_benchmark_choices(monkeypatch):
    async def model(prompt, payload, *args, **options):
        if options['stage'] == 'plan_search_scope':
            return {'relation': 'single', 'survey': True, 'scopes': []}
        names = ['SWE-bench', 'WebArena'] if payload.get('search_scope') == 'System One' else ['WebArena']
        return {'benchmarks': [_plan(name).model_dump() for name in names]}

    monkeypatch.setattr(models, '_json', model)
    monkeypatch.setattr(flow.catalog, 'expand_proposals', lambda client, plans, profile: asyncio.sleep(0, plans))
    request = flow.BenchmarkSearchRequest(
        originalIdea='tôi đang muốn tìm hiểu về agent cũng như là system one model',
        query='Jev model benchmarks software agents automated decision-making',
        fields={'topic': {'value': 'Tìm hiểu về benchmark của Jev'},
                'domain': {'value': 'Agent phần mềm và các hệ thống ra quyết định tự động.'},
                'research_problem': {'value': 'Jev được đánh giá bằng những benchmark nào?'}},
    )
    agent, system_one = asyncio.run(flow.benchmark_options(request))
    assert (agent.scope, agent.plan.name) == ('Agentic AI', 'WebArena')
    assert 'Jev' not in agent.query
    assert 'research_problem' not in agent.fields
    assert (system_one.scope, system_one.plan.name) == ('System One', 'JevBench')
    assert system_one.fields['research_problem'] == request.fields['research_problem']


@pytest.mark.parametrize('idea', ['Tìm benchmark cho agent dùng System One model',
                                 'Tìm hiểu về agent và System One model, nhưng chỉ lấy benchmark Agent'])
def test_joint_or_qualified_legacy_ideas_still_use_scope_planner(monkeypatch, idea):
    async def model(*args, **kwargs):
        return {'relation': 'joint', 'survey': True, 'scopes': []}

    monkeypatch.setattr(models, '_json', model)
    profile = {'query': 'Agentic AI', 'originalIdea': idea, 'fields': {}}
    assert [p.get('scope_relation') for p in asyncio.run(models.search_profiles(profile))] == ['joint']


@pytest.mark.parametrize('survey,count', [(True, 3), (False, 2)])
def test_broad_survey_reserves_more_benchmark_proposals(monkeypatch, survey, count):
    async def proposals(prompt, profile, *args, **kwargs):
        assert ('distinct capabilities' in prompt) == survey
        return {'benchmarks': [_plan(name).model_dump() for name in ('WebArena', 'GAIA', 'OSWorld')]}

    monkeypatch.setattr(models, '_json', proposals)
    assert len(asyncio.run(models.propose({'survey': survey}))) == count


def test_named_jevbench_survives_survey_proposal_omission(monkeypatch):
    async def proposals(*args, **kwargs):
        return {'benchmarks': []}

    monkeypatch.setattr(models, '_json', proposals)
    profile = {'query': 'Survey typed decision model benchmarks including JevBench.', 'survey': True}
    plans = asyncio.run(models.propose(profile))
    assert [plan.name for plan in plans] == ['JevBench']
    assert plans[0].documentation == 'https://github.com/fstandhartinger/jevbench'

    profile['query'] = 'Survey typed decision models and exclude JevBench.'
    assert asyncio.run(models.propose(profile)) == []


@pytest.mark.parametrize('abstract,expected', [('A survey of human choices.', False), ('We benchmark Jev and Clef.', True)])
def test_survey_origin_check_uses_the_requested_model_family(monkeypatch, abstract, expected):
    plan = _plan('Example')
    scope = {'query': 'Survey typed System One decision models such as Jev and Clef.', 'survey': True}

    async def scholar(*args, **kwargs):
        return {'data': [{'paperId': 'origin', 'title': plan.seed_title, 'abstract': abstract}]}

    async def decide(client, rows, prompt, criteria, *, profile):
        assert profile.get('survey_scope') == scope['query']
        return {'origin': ('introduces', None)}

    monkeypatch.setattr(flow, 'scholar', scholar)
    monkeypatch.setattr(models, 'decide', decide)
    assert bool(asyncio.run(flow.seed_for(None, plan, scope))) is expected


@pytest.mark.parametrize('provider', ['scholar', 'arxiv'])
@pytest.mark.parametrize('prefix,expected', [('WebArena', True), ('Another benchmark', False)])
def test_explicit_origin_id_matches_an_optional_benchmark_title_prefix(monkeypatch, provider, prefix, expected):
    subtitle = 'A Realistic Web Environment for Building Autonomous Agents'
    plan = _plan('WebArena').model_copy(update={'arxiv': '2307.13854', 'seed_title': subtitle})
    title = f'{prefix}: {subtitle}'

    async def scholar(_client, route, **kwargs):
        if route == '/paper/ARXIV:2307.13854' and provider == 'scholar':
            return {'paperId': 'origin', 'title': title, 'externalIds': {'ArXiv': '2307.13854'}}
        return None

    async def arxiv_metadata(_client, identifier):
        assert identifier == '2307.13854'
        return {'title': title} if provider == 'arxiv' else {}

    async def decide(_client, rows, *_args, **_kwargs):
        return {rows[0]['id']: ('introduces', None)}

    monkeypatch.setattr(flow, 'scholar', scholar)
    monkeypatch.setattr(flow.arxiv, 'abstract_metadata', arxiv_metadata)
    monkeypatch.setattr(models, 'decide', decide)
    origin = asyncio.run(flow.seed_for(None, plan, {'query': 'WebArena'}))
    assert (origin is not None) is expected
    if origin:
        assert origin['title'] == title and origin['arxiv_id'] == '2307.13854'


def test_survey_publishes_only_benchmarks_with_a_confirmed_origin():
    unverified, confirmed = _plan('Moral Machine'), _plan('WebArena')
    origin = flow.row_from({'paperId': 'origin', 'title': confirmed.seed_title})
    groups = [(unverified, {'survey': True, 'sota': flow.sota.snapshot(unverified, None)}),
              (confirmed, {'survey': True, 'sota': flow.sota.snapshot(confirmed, origin)})]
    assert [result.benchmark for result in flow._result(groups, 3).sota] == ['WebArena']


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


def test_benchmark_options_keeps_scopes_without_starting_paper_search(monkeypatch):
    profiles = [
        {'query': 'Agents', 'fields': {'topic': 'Agents'}, 'search_scope': 'Agents', 'survey': True},
        {'query': 'Decisions since 2024', 'fields': {'topic': 'Decisions'},
         'search_scope': 'Decisions', 'survey': True},
    ]

    async def scopes(profile):
        assert profile['originalIdea'] == 'Explore two fields'
        return profiles

    async def propose(profile):
        return [_plan('AgentBench' if profile['search_scope'] == 'Agents' else 'DecisionBench')]

    async def no_papers(*args, **kwargs):
        pytest.fail('Discovery must not start paper search')

    monkeypatch.setattr(models, 'search_profiles', scopes)
    monkeypatch.setattr(models, 'propose', propose)
    monkeypatch.setattr(flow.catalog, 'expand_proposals', lambda client, plans, profile: asyncio.sleep(0, plans))
    monkeypatch.setattr(flow, 'seed_for', no_papers)
    monkeypatch.setattr(flow, '_group', no_papers)
    request = flow.BenchmarkSearchRequest(query='Both fields', originalIdea='Explore two fields')
    choices = asyncio.run(flow.benchmark_options(request))
    assert [(choice.scope, choice.plan.name, choice.query, choice.fields) for choice in choices] == [
        ('Agents', 'AgentBench', 'Agents', {'topic': 'Agents'}),
        ('Decisions', 'DecisionBench', 'Decisions since 2024', {'topic': 'Decisions'}),
    ]


@pytest.mark.parametrize('scope', ['Decisions', None])
def test_selected_benchmark_skips_discovery_and_uses_its_scope_dates(monkeypatch, scope):
    original_idea = 'Agents and Decisions, only results on the official test split'
    selected = {
        'plan': _plan('DecisionBench').model_dump(mode='json'),
        'query': 'Find Decisions papers since 2024',
        'scope': scope,
        'survey': True,
        'fields': {'topic': 'Decisions', 'constraints': [{'value': 'Use the original protocol'}]},
    }
    seen = []

    async def no_discovery(*args, **kwargs):
        pytest.fail('Selected search must bypass broader benchmark discovery')

    async def seed(client, plan, profile):
        assert plan.name == 'DecisionBench'
        return flow.row_from({'paperId': 'decision-origin', 'title': plan.seed_title})

    async def search(client, plan, seed, profile, cutoff, state, *, pdf_client):
        seen.append(plan.name)
        assert profile['query'] == selected['query']
        assert profile['originalIdea'] == (selected['query'] if scope else original_idea)
        assert profile['fields'] == selected['fields']
        assert cutoff == date(2024 if scope else 2026, 1, 1)
        row = flow.row_from({'paperId': 'decision-paper', 'title': 'A paper on the chosen benchmark'})
        state.update(candidates=[row], verified=[row])

    monkeypatch.setattr(models, 'search_profiles', no_discovery)
    monkeypatch.setattr(models, 'propose', no_discovery)
    monkeypatch.setattr(flow, 'seed_for', seed)
    monkeypatch.setattr(flow, '_group', search)
    workflow = flow._workflow(None, None, None, [])
    response = asyncio.run(workflow.ainvoke({
        'query': 'Explore Agents and Decisions',
        'originalIdea': original_idea,
        'fields': {'topic': 'Agents and Decisions'},
        'profileFromPublicationDate': '2026-01-01',
        'selection': selected,
    }))
    assert seen == ['DecisionBench']
    assert response['ranked'] == ['decision-paper']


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

@pytest.mark.parametrize(('query', 'expect_leaders'), [
    ('Survey benchmark evidence for Agents', False),
    ('Survey benchmarks for Agents and find SOTA', True),
])
def test_survey_only_runs_rankings_when_requested(monkeypatch, query, expect_leaders):
    ranked = []
    plan = _plan('Agents')

    async def leaders(client, pdf_client, plan, *args):
        ranked.append(plan.name)

    async def search(client, plan, seed, profile, cutoff, state, *, pdf_client):
        row = flow.row_from({'paperId': 'evidence', 'title': 'Study on Agents'})
        state.update(candidates=[row], verified=[row])

    monkeypatch.setattr(models, 'search_profiles',
                        lambda profile: asyncio.sleep(0, [{**profile, 'survey': True}]))
    monkeypatch.setattr(models, 'propose', lambda profile: asyncio.sleep(0, [plan]))
    monkeypatch.setattr(flow.catalog, 'expand_proposals', lambda client, plans, profile: asyncio.sleep(0, plans))
    monkeypatch.setattr(flow, 'seed_for', lambda *args: asyncio.sleep(0, flow.row_from({
        'paperId': 'origin', 'title': plan.seed_title,
    })))
    monkeypatch.setattr(flow, '_group', search)
    monkeypatch.setattr(flow, '_search_sota', leaders)
    monkeypatch.setattr(flow, '_recover_sota', lambda *args: asyncio.sleep(0))

    result = asyncio.run(flow._workflow(None, None, None, []).ainvoke({'query': query}))
    assert result['ranked'] == ['evidence']
    assert ranked == (['Agents'] if expect_leaders else [])

def test_progressive_runner_yields_papers_before_completion(monkeypatch):
    async def run():
        release_baseline = asyncio.Event()
        partial = flow.BenchmarkSearchResult(ranked=['first-paper'])
        final = flow.BenchmarkSearchResult(ranked=['first-paper', 'second-paper'])

        async def search(request, *, on_snapshot, progressive):
            assert progressive
            on_snapshot(partial)
            await release_baseline.wait()
            return final

        monkeypatch.setattr(flow, 'benchmark_search', search)
        stream = flow.stream_benchmark_search(flow.BenchmarkSearchRequest(query='Agentic AI'))
        async with aclosing(stream):
            status, result = await asyncio.wait_for(anext(stream), 1)
            assert (status, result) == ('running', partial)
            release_baseline.set()
            assert await asyncio.wait_for(anext(stream), 1) == ('completed', final)

    asyncio.run(run())


def test_progressive_search_continues_past_the_blocking_request_budget(monkeypatch):
    class Workflow:
        async def ainvoke(self, payload, config, *, durability):
            await asyncio.sleep(.04)
            return {'ranked': ['late-paper']}

    monkeypatch.setattr(flow.settings, 'cloudflare_account_id', 'fixture')
    monkeypatch.setattr(flow.settings, 'cloudflare_api_token', SecretStr('fixture'))
    monkeypatch.setattr(flow, '_RUN_SECONDS', .01)
    monkeypatch.setattr(flow, '_workflow', lambda *args: Workflow())
    request = flow.BenchmarkSearchRequest(query='Benchmark acquisition')

    async def run():
        original = await flow.benchmark_search(request)
        progressive = await flow.benchmark_search(request, progressive=True)
        assert original.ranked == []
        assert progressive.ranked == ['late-paper']

    asyncio.run(run())
