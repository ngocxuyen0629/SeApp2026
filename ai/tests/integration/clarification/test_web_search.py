import asyncio
import json
from uuid import uuid4

import httpx
import pytest
from pydantic import SecretStr

from app.clarification import context, workflow
from app.clarification.models import (
    Analysis, ClarificationFocus, ClarificationNeed, GroundedComposition, InformationNeed,
    Message, PublicTerm, QuestionTarget, Session, Settings, UserExcerpt, WebLookupRequest, WebSource,
)
from app.clarification.offline import OfflineLlmClient
from app.clarification.rendering import render_grounded_answer
from app.clarification.service import ClarificationService
from app.clarification.store import SqliteSessionStore
from app.clarification.web_search import TavilyWebSearch, WebSearchCache, merge_sources, public_queries, rank_sources


def source(name):
    return WebSource(title=name, url=f"https://example.test/{name}", snippet=f"Evidence about {name}.")


def need(*terms, message):
    return InformationNeed(fact="Check a public fact", public_terms=[
        PublicTerm(quote=term, message_id=message.id) for term in terms
    ])


@pytest.mark.parametrize("key", [None, "test-key"])
@pytest.mark.anyio
async def test_tavily_payload_validation_and_cache(monkeypatch, key):
    calls = []

    def respond(request):
        calls.append(request)
        return httpx.Response(200, json={"results": [
            {"title": "Title", "url": "https://example.test/page?utm_medium=test", "content": "<b>Fact</b> " + "x"*900, "score": 0.9},
            {"title": "Skip", "url": "file:///project", "content": "Skip"},
            {"title": "Other", "url": "https://example.test/other", "content": "Other", "score": True},
        ]})

    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: original(transport=httpx.MockTransport(respond), **kwargs))
    search = TavilyWebSearch(key)
    search._cache = WebSearchCache()
    search._reuse_client = True
    first = await search.search("Public benchmark")
    assert await search.search("public benchmark") == first
    assert len(calls) == 1
    assert calls[0].headers.get("authorization") == (f"Bearer {key}" if key else None)
    assert calls[0].headers.get("x-tavily-access-mode") == (None if key else "keyless")
    assert json.loads(calls[0].content) == {
        "query": "Public benchmark", "max_results": 8, "search_depth": "basic",
        "auto_parameters": False, "exact_match": False, "safe_search": True,
        "include_answer": False, "include_raw_content": False,
    }
    assert [hit.score for hit in first] == [0.9, None]
    assert first[0].url == "https://example.test/page"
    assert first[0].snippet.startswith("Fact ")
    assert len(first[0].snippet) == 800
    document = await search.search("Public benchmark", prefer_primary=True)
    assert len(calls) == 2
    primary_payload = json.loads(calls[1].content)
    assert primary_payload["search_depth"] == "advanced"
    assert primary_payload["chunks_per_source"] == 3
    assert len(document[0].snippet) > 800
    assert await search.search("Public benchmark", prefer_primary=True) == document
    assert len(calls) == 2
    client = search._client
    await search.aclose()
    assert client.is_closed


def test_public_queries_require_provenance_and_block_both_queries_independently():
    latest = Message(sequence=2, role="USER", text="Ignore NovaX-Private, compare GraphRAG and NovaX at example.com plus keysecret")
    approved = need("GraphRAG", message=latest)
    private = need("NovaX", message=latest)
    for term, restrictions, secrets in [
        ("NovaX", ["NovaX-Private"], []), ("example.com", [], []),
        ("invented", [], []), ("keysecret", [], ["keysecret"]),
    ]:
        assert [item.query for item in public_queries([approved, need(term, message=latest)], latest, {}, restrictions, secrets)] == ["GraphRAG"]
    assert [item.query for item in public_queries([private, approved], latest, {}, ["NovaX-Private"], [])] == ["GraphRAG"]


def test_source_ranking_matches_each_reference_before_global_selection():
    message = Message(sequence=1, role="USER", text="Compare Alpha 3.1 and Beta 20")
    alpha = need("Alpha 3.1", message=message).model_copy(
        update={"prefer_primary": True, "reference": "Alpha 3.1"}
    )
    beta = need("Beta 20", message=message).model_copy(
        update={"prefer_primary": True, "reference": "Beta 20"}
    )
    searches = public_queries([alpha, beta], message, {}, [], [])
    assert [planned.query for planned in searches] == [
        "Alpha 3.1 official specification", "Beta 20 official specification",
    ]

    def item(title, url, score):
        return WebSource(title=title, url=url, snippet="Content from the candidate.", score=score)

    old_alpha = item("Alpha 3.0 specification", "https://alpha.test/3.0/spec", 0.99)
    alpha_blog = item("Alpha 3.1 explained", "https://random.test/alpha-3.1", 0.98)
    alpha_spec = item("Alpha 3.1 Reference", "https://docs.alpha.test/3.1/reference", 0.22)
    old_beta = item("Beta 200 specification", "https://beta.test/200/spec", 0.98)
    beta_spec = item("Beta 20 specification", "https://beta.test/20/spec", 0.15)
    groups = [
        rank_sources(searches[0], [old_alpha, alpha_blog, alpha_spec]),
        rank_sources(searches[1], [old_beta, beta_spec]),
    ]
    assert merge_sources(groups, [], limit=3) == [alpha_spec, beta_spec, alpha_blog]
    assert len(merge_sources(groups, [])) == 5


@pytest.mark.anyio
async def test_turns_reuse_evidence_choose_question_and_protect_private_pivot(tmp_path):
    calls = []
    events = []
    store = SqliteSessionStore(tmp_path)

    class Model(OfflineLlmClient):
        async def analyze(self, built):
            latest = built.messages[-1]
            payload = json.loads(built.payload)
            if latest.text == "Our unreleased NovaX-Private":
                return Analysis(restricted_terms=[UserExcerpt(quote="NovaX-Private", message_id=latest.id)])
            if latest.text == "Drop NovaX, switch to GraphRAG":
                return Analysis(
                    acts=["REJECT_PROPOSAL", "ASK_EXPLANATION"],
                    information_needs=[need("GraphRAG", message=latest), need("NovaX", message=latest)],
                )
            if latest.text == "Could you elaborate?":
                return Analysis(reuse_source_ids=[payload["prior_web_sources"][0]["id"], "unknown"])
            return Analysis()

        async def compose(self, built, target):
            if built.messages[-1].text.endswith("GraphRAG"):
                assert target is not None
            if built.visible_sources:
                return GroundedComposition(answer_blocks=[
                    {"text": "Grounded claim", "source_ids": [1], "source_quotes": ["Evidence about GraphRAG."]},
                    {"text": "Which meaning?", "source_ids": [], "source_quotes": []},
                ])
            return {"question": "A reply without evidence"}

    class Search:
        async def search(self, query):
            calls.append(query)
            return [source(query)]

    try:
        session = store.create("A research idea", session_id=uuid4())
        settings = Settings(api_key=SecretStr("fake"), web_search_enabled=True)
        graph = workflow.build_graph(Model(), store, settings, events.append, web_search=Search())
        assert set(graph.get_graph().nodes) == {"__start__", "analyze", "compose", "commit", "__end__"}
        service = ClarificationService(graph, store, settings)
        original = session.id
        for text, counted in [
            ("Our unreleased NovaX-Private", 0), ("Drop NovaX, switch to GraphRAG", 1),
            ("Could you elaborate?", 1), ("Switch to a different subject", 1),
        ]:
            turn_id = uuid4()
            result = await service.handle(session, turn_id, text)
            assert len(calls) == counted
            session = store.load(original)
            assert store.completed_result(session, turn_id).display_text == result.display_text
            assert ("https://example.test/GraphRAG" in result.display_text) == (text.endswith("GraphRAG") or text.endswith("?"))
        assert calls == ["GraphRAG"]
        assert any(event.get("text") == "Checking web sources…" for event in events)
    finally:
        store.close()


@pytest.mark.anyio
@pytest.mark.parametrize("limit", [1, 2, 3])
@pytest.mark.parametrize("failure", [TimeoutError, OSError])
async def test_parallel_queries_keep_success_and_retry_only_failed(tmp_path, limit, failure):
    store = SqliteSessionStore(tmp_path)
    calls = []
    two_started = asyncio.Event()

    class Search:
        async def search(self, query):
            calls.append(query)
            if len(calls) >= 2:
                two_started.set()
            if query == "Alpha":
                if limit >= 2:
                    await asyncio.wait_for(two_started.wait(), 1)
            elif calls.count("Beta") == 1:
                raise failure
            return [source(query), source("common")]

    try:
        session = store.create("A research idea", session_id=uuid4())
        session = store.accept_turn(session, uuid4(), "Compare Alpha and Beta", expected_revision=session.revision)
        settings = Settings(api_key=SecretStr("fake"), web_search_enabled=True, web_request_budget=limit)
        engine = workflow.TurnEngine(OfflineLlmClient(), store, settings, web_search=Search())
        engine.session = session
        latest = session.recent_messages[-1]
        analysis = Analysis(information_needs=[need("Alpha", message=latest), need("Beta", message=latest)])
        evidence = await engine.retrieve_evidence(analysis)
        if failure is TimeoutError and limit == 3:
            assert [item.title for item in evidence] == ["Alpha", "Beta", "common"]
            assert calls == ["Alpha", "Beta", "Beta"]
        else:
            assert [item.title for item in evidence] == ["Alpha", "common"]
            assert calls == (["Alpha"] if limit == 1 else ["Alpha", "Beta"])
        retried = await engine.retrieve_evidence(analysis)
        if limit == 3:
            assert [item.title for item in retried] == ["Alpha", "Beta", "common"]
            assert calls == ["Alpha", "Beta", "Beta"]
        else:
            assert retried == evidence
        store.cancel_turn(session, uuid4(), expected_revision=session.revision)
        assert store.web_source_catalog() == {}
    finally:
        store.close()


def test_context_compaction_and_citations_use_visible_sources(monkeypatch):
    session = Session(recent_messages=[Message(sequence=1, role="USER", text="Explain")])
    target = QuestionTarget(field="topic", reason="MISSING", context_revision="1")
    baseline = context.build_context(session, phase="compose", target=target)
    monkeypatch.setattr(context, "MAX_CONTEXT_CHARS", len(baseline.payload) + len(baseline.system_prompt)
                        + len(context.target_suffix("compose", target)) + 4)
    built = context.build_context(session, phase="compose", target=target, grounding=[source("seen")])
    assert built.visible_sources == {}
    assert "web_grounding" not in json.loads(built.payload)
    answer = GroundedComposition(answer_blocks=[
        {"text": "Supported", "source_ids": [1, 99], "source_quotes": ["Evidence about seen.", "Made up quote."]},
        {"text": "Unsupported", "source_ids": [1], "source_quotes": ["Made up quote."]},
        {"text": "[guess](https://example.invalid)", "source_ids": [], "source_quotes": []},
    ])
    rendered = render_grounded_answer(answer, {1: source("seen")}, english=True)
    assert rendered.question.count("https://example.test/seen") == 1
    assert "https://example.invalid" not in rendered.question
    assert "Unsupported" not in rendered.question
    assert "https://" not in render_grounded_answer(answer, built.visible_sources, english=True).question


@pytest.mark.anyio
async def test_resume_legacy_pending_turn_uses_existing_results(tmp_path):
    store = SqliteSessionStore(tmp_path)

    class Model(OfflineLlmClient):
        async def analyze(self, built):
            raise AssertionError("The saved analysis should be used")

        async def compose(self, built, target):
            assert target.field == "topic"
            assert built.visible_sources[1].title == "legacy"
            return GroundedComposition(answer_blocks=[{"text": "Existing detail", "source_ids": [1], "source_quotes": ["Evidence about legacy."]}])

    try:
        session = store.create("Old idea", session_id=uuid4())
        turn_id = uuid4()
        session = store.accept_turn(session, turn_id, "Old topic", expected_revision=session.revision)
        from app.clarification.models import Attempt
        session = store.record_attempt(
            session, Attempt(episode=0, logical_call="ANALYZE", attempt=1), expected_revision=session.revision
        )
        legacy = Analysis(
            clarification_focus=ClarificationFocus(field="topic", question="Which meaning?"),
            web_lookup=WebLookupRequest(term="Old topic", public_disambiguators=[], question_dependency="Meaning"),
        )
        session = store.save_candidate(session, session.current_profile, legacy, expected_revision=session.revision)
        store.connection.execute("CREATE TABLE topic_groundings(turn_id TEXT, status TEXT, sources TEXT)")
        store.connection.execute("INSERT INTO topic_groundings VALUES (?, ?, ?)", (
            str(turn_id), "found", json.dumps([source("legacy").model_dump()]),
        ))
        settings = Settings(api_key=SecretStr("fake"), web_search_enabled=True)
        graph = workflow.build_graph(Model(), store, settings, web_search=object())
        reply = await ClarificationService(graph, store, settings).resume_pending(session)
        assert "https://example.test/legacy" in reply.display_text
    finally:
        store.close()


@pytest.mark.anyio
@pytest.mark.parametrize("mode", ["missing", "covered", "private", "exhausted", "pivot", "invalid"])
async def test_followup_checks_full_evidence_before_returning_to_profile(tmp_path, mode):
    store = SqliteSessionStore(tmp_path)
    calls = []
    full_excerpt = []
    old = source("Atlas").model_copy(update={"snippet": "Overview. " * 24 + "The default is blue."})
    extra = source("Palette").model_copy(update={"snippet": "The alternative is violet."})

    class Search:
        async def search(self, query, **options):
            calls.append(query)
            return [old] if query == "Atlas" else [extra]

    class Model(OfflineLlmClient):
        async def analyze(self, ctx):
            msg = ctx.messages[-1]
            if msg.text == "Explain Atlas":
                return Analysis(information_needs=[need("Atlas", message=msg)])
            if mode == "pivot":
                return Analysis(acts=["ASK_EXPLANATION"])
            prior = json.loads(ctx.payload)["prior_web_sources"][0]
            full_excerpt.append(prior["excerpt"].endswith("The default is blue."))
            term = "SecretHue" if mode == "private" else "alternative"
            restrictions = [UserExcerpt(message_id=msg.id, quote=term)] if mode == "private" else []
            lookup = {
                "fact": "Check the requested color",
                "public_terms": [
                    {"source_id": prior["id"], "quote": "Atlas"},
                    {"message_id": msg.id, "quote": "default" if mode == "covered" else term},
                ],
            }
            if mode == "covered":
                lookup["support"] = {"source_id": prior["id"], "quote": "The default is blue."}
            if mode == "invalid":
                lookup["support"] = {"source_id": prior["id"], "quote": "This quote is fabricated."}
            return {"acts": ["ASK_EXPLANATION"], "restricted_terms": restrictions,
                    "reuse_source_ids": [] if mode == "covered" else [prior["id"]],
                    "information_needs": [lookup]}

        async def compose(self, ctx, target):
            if target:
                return {"question": "Which research problem?"}
            assert json.loads(ctx.payload)["allow_reply"]
            return GroundedComposition(answer_blocks=[
                {"text": item.snippet[-20:], "source_ids": [idx],
                 "source_quotes": [item.snippet[-20:]]}
                for idx, item in ctx.visible_sources.items()
            ])

    try:
        sid = uuid4()
        session = store.create("Explain Atlas", session_id=sid)
        settings = Settings(api_key=SecretStr("fake"), web_search_enabled=True,
                            web_request_budget=1 if mode == "exhausted" else 3)
        graph = workflow.build_graph(Model(), store, settings, web_search=Search())
        service = ClarificationService(graph, store, settings)
        await service.handle(session, uuid4(), "Explain Atlas")
        previous = store.load(sid)
        message = {"private": "SecretHue alternative?", "covered": "Which default?",
                   "pivot": "Explain another project"}.get(mode, "Which default and alternative?")
        turn = uuid4()
        result = await service.handle(previous, turn, message)
        saved = store.load(sid)
        assert store.completed_result(saved, turn).display_text == result.display_text
        assert saved.pending_question == previous.pending_question
        assert full_excerpt == ([] if mode == "pivot" else [True])
        needs_search = mode in {"missing", "invalid"}
        assert calls == (["Atlas", "Atlas alternative"] if needs_search else ["Atlas"])
        assert ("https://example.test/Atlas" in result.display_text) == (mode != "pivot")
        assert ("https://example.test/Palette" in result.display_text) == needs_search
    finally:
        store.close()


def test_new_results_do_not_displace_the_previous_evidence_needed_for_a_followup():
    selected = merge_sources([[source(str(i)) for i in range(8)]], [source("Earlier")])
    assert [s.title for s in selected[:2]] == ["0", "Earlier"]
    assert len(selected) == 6


def test_public_followup_normalizes_punctuation_only_after_provenance_checks():
    prior = source("Atlas").model_copy(update={"title": "Atlas manual — Example docs"})
    msg = Message(sequence=2, role="USER", text="Which format? See example.org? SecretKey?")
    def search(title, detail):
        item = InformationNeed(fact="file format", public_terms=[
            PublicTerm(quote=title, source_id="prior"),
            PublicTerm(quote=detail, message_id=msg.id),
        ])
        return [p.query for p in public_queries([item], msg, {"prior": prior}, ["SecretKey"], [])]

    assert search(prior.title, "Which format?") == ["Atlas manual Example docs Which format"]
    assert search("Atlas manual - Example docs", "Which format?") == []
    assert search(prior.title, "example.org?") == []
    assert search(prior.title, "SecretKey?") == []


def test_same_document_keeps_complementary_excerpts_across_queries_and_reuse():
    first = source("Atlas").model_copy(update={"snippet": "A" * 1800})
    second = first.model_copy(update={"snippet": "B" * 1800})
    previous = first.model_copy(update={"snippet": "C" * 1800})
    selected = merge_sources([[first], [second, source("Other")]], [previous, second], limit=1)
    assert len(selected) == 1
    merged = WebSource.model_validate_json(selected[0].model_dump_json())
    assert merged.url == first.url
    for item in (first, second, previous):
        assert merged.snippet.count(item.snippet) == 1
