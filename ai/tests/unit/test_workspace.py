import asyncio
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import UUID

import httpx
import pytest
from langchain_core.messages import AIMessage

from app.core.errors import ApiProblem
from app.papers.openalex_client import OpenAlexClient
from app.workspace import WorkspaceRequest, plan_action


def request():
    return WorkspaceRequest(message="Chọn 10 bài đầu rồi so sánh", original_idea="AI tutoring",
        papers=[{"id": str(UUID(int=i+1)), "title": f"Paper {i}", "selected": False} for i in range(12)])


def model(name, args):
    bound = Mock(ainvoke=AsyncMock(return_value=AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": "one"}])))
    return Mock(bind_tools=Mock(return_value=bound))


def test_langchain_tool_call_preserves_the_ten_selected_ids():
    req = request()
    ids = [str(p.id) for p in req.papers[:10]]
    client = model("ComparePapers", {"paper_ids": ids})
    plan = asyncio.run(plan_action(req, client))
    assert plan.action == "compare_papers"
    assert [str(i) for i in plan.paper_ids] == ids
    assert client.bind_tools.call_args.kwargs == {"tool_choice": "required", "parallel_tool_calls": False}


def test_unknown_paper_id_is_rejected_before_any_execution():
    with pytest.raises(ApiProblem) as error:
        asyncio.run(plan_action(request(), model("ComparePapers", {"paper_ids": [str(UUID(int=999))]})))
    assert error.value.code == "CHAT_PLAN_FAILED"


def test_verify_gap_uses_project_id_or_requests_a_selection():
    req = request().model_copy(update={"message": "Kiểm chứng gap thứ hai"})
    selected_id = UUID(int=202)
    req = WorkspaceRequest.model_validate({
        **req.model_dump(),
        "gaps": [{"id": UUID(int=201), "title": "Gap one"}, {"id": selected_id, "title": "Gap two"}],
        "gap_report": [UUID(int=201), selected_id],
    })
    assert asyncio.run(plan_action(req, model("VerifyGap", {"gap_number": 2}))).gap_id == selected_id
    conflict = model("VerifyGap", {"gap_number": 2, "gap_id": str(req.gaps[0].id)})
    assert asyncio.run(plan_action(req, conflict)).gap_id is None
    assert asyncio.run(plan_action(req, model("VerifyGap", {"gap_id": None}))).gap_id is None
    removed = req.model_copy(update={"gaps": req.gaps[:1]})
    assert asyncio.run(plan_action(removed, model("VerifyGap", {"gap_number": 2}))).gap_id is None
    assert asyncio.run(plan_action(removed, model("VerifyGap", {"gap_number": 12}))).gap_id is None
    with pytest.raises(ApiProblem) as error:
        asyncio.run(plan_action(req, model("VerifyGap", {"gap_id": str(UUID(int=999))})))
    assert error.value.code == "CHAT_PLAN_FAILED"


def test_verify_gap_resolves_open_or_only_gap_without_guessing():
    req = WorkspaceRequest(message="Kiểm chứng đi", original_idea="AI tutoring", papers=[],
        gaps=[{"id": UUID(int=1), "title": "First"}, {"id": UUID(int=2), "title": "Second"}])
    client = model("VerifyGap", {"use_open_or_only_gap": True})
    assert asyncio.run(plan_action(req, client)).gap_id is None
    opened = req.model_copy(update={"active_gap_id": UUID(int=2)})
    assert asyncio.run(plan_action(opened, client)).gap_id == UUID(int=2)
    only = req.model_copy(update={"gaps": req.gaps[:1]})
    assert asyncio.run(plan_action(only, client)).model_dump() == {"action": "verify_gap", "gap_id": UUID(int=1)}


def test_future_publication_cutoff_is_rejected():
    with pytest.raises(ApiProblem):
        asyncio.run(plan_action(request(), model("SearchPapers", {
            "published_after": (date.today()+timedelta(days=1)).isoformat(), "newest": True})))


def test_newest_search_returns_date_and_does_not_claim_search_has_already_run():
    plan = asyncio.run(plan_action(request(), model("SearchPapers", {
        "published_after": "2024-11-15", "newest": True, "limit": 100})))
    assert plan.published_after == date(2024, 11, 15)
    assert plan.newest is True
    assert plan.query is None

def test_citation_ranking_combines_with_date_without_requiring_a_minimum():
    req = request().model_copy(update={"message": "Lấy mấy bài có cite lớn trong 3 năm gần đây thôi"})
    plan = asyncio.run(plan_action(req, model("SearchPapers", {
        "published_after": "2023-11-23", "most_cited": True, "limit": 5})))
    assert plan.published_after == date(2023, 11, 23)
    assert plan.most_cited is True
    assert plan.min_citations is None


def test_model_failure_does_not_fall_back_to_a_mutation():
    client = Mock(bind_tools=Mock(side_effect=RuntimeError("private provider body")))
    with pytest.raises(ApiProblem) as error:
        asyncio.run(plan_action(request(), client))
    assert error.value.code == "CHAT_PLAN_FAILED"
    assert "private" not in error.value.message


def test_planner_allows_markdown_for_direct_user_replies():
    text = "### Bước tiếp theo\n\n- **Chọn bài để so sánh.**"
    client = model("Respond", {"message": text})
    plan = asyncio.run(plan_action(request(), client))
    assert plan.message == text
    prompt = client.bind_tools.return_value.ainvoke.call_args.args[0][0].content
    assert "tiêu đề nhỏ" in prompt and "danh sách" in prompt


def test_gateway_json_text_is_parsed_by_langchain_and_still_validated():
    bound = Mock(ainvoke=AsyncMock(return_value=AIMessage(content='```json\n{"action":"compare_papers","paper_ids":["00000000-0000-0000-0000-000000000001"]}\n```')))
    client = Mock(bind_tools=Mock(return_value=bound))
    assert asyncio.run(plan_action(request(), client)).paper_ids == [UUID(int=1)]
    bound.ainvoke.return_value = AIMessage(content='{"action":"compare_papers","paper_ids":["00000000-0000-0000-0000-000000000999"]}')
    with pytest.raises(ApiProblem):
        asyncio.run(plan_action(request(), client))


def test_openalex_applies_date_filter_and_newest_order(monkeypatch):
    seen = []
    class Client:
        async def __aenter__(self): return self
        async def __aexit__(self, *_): pass
        async def get(self, url, params):
            seen.append(params)
            return httpx.Response(200, json={"results": []}, request=httpx.Request("GET", url))
    monkeypatch.setattr("app.papers.openalex_client.httpx.AsyncClient", lambda **_: Client())
    asyncio.run(OpenAlexClient().search("AI tutoring", from_publication_date=date(2024, 11, 15), newest=True))
    assert set(seen[0]["filter"].split(",")) == {"from_publication_date:2024-11-15", f"to_publication_date:{date.today().isoformat()}"}
    assert seen[0]["sort"] == "publication_date:desc"


def test_openalex_combines_date_and_inclusive_citation_filter_with_citation_order(monkeypatch):
    seen = []

    class Client:
        async def __aenter__(self): return self
        async def __aexit__(self, *_): pass
        async def get(self, url, params):
            seen.append(params)
            return httpx.Response(200, json={"results": []}, request=httpx.Request("GET", url))

    monkeypatch.setattr("app.papers.openalex_client.httpx.AsyncClient", lambda **_: Client())
    asyncio.run(OpenAlexClient().search('"WebArena"~14~"evaluate" cites:W42', from_publication_date=date(2024, 11, 15),
                                      newest=True, most_cited=True, min_citations=20))
    assert seen[0]["search"] == '"WebArena"~14~"evaluate"'
    assert seen[0]["sort"] == "cited_by_count:desc"
    assert set(seen[0]["filter"].split(",")) == {
        "from_publication_date:2024-11-15", f"to_publication_date:{date.today().isoformat()}",
        "cited_by_count:>19", "cites:W42"
    }


@pytest.mark.parametrize("name,args,action", [
    ("GetPaperDetails", {"paper_id": str(UUID(int=1))}, "get_paper_details"),
    ("GetPaperDetails", {"doi": "10.1234/test"}, "get_paper_details"),
    ("ExploreCitations", {"paper_id": str(UUID(int=1)), "relation": "references", "limit": 5}, "explore_citations"),
    ("RecommendPapers", {"paper_ids": [str(UUID(int=1))], "exclude_paper_ids": [str(UUID(int=2))]}, "recommend_papers"),
])
def test_source_tools_preserve_identifiers_and_arguments(name, args, action):
    req = request().model_copy(update={"message": "Xem DOI 10.1234/test"})
    result = asyncio.run(plan_action(req, model(name, args)))
    assert result.action == action
    assert result.model_dump(mode="json").items() >= args.items()


@pytest.mark.parametrize("name,args", [
    ("GetPaperDetails", {"doi": "10.1234/invented"}),
    ("GetPaperDetails", {"paper_id": str(UUID(int=999))}),
    ("GetPaperDetails", {"paper_id": str(UUID(int=1)), "doi": "10.1234/test"}),
    ("ExploreCitations", {"paper_id": str(UUID(int=999)), "relation": "citations"}),
    ("ExploreCitations", {"paper_id": str(UUID(int=1)), "relation": "citations", "limit": 51}),
    ("RecommendPapers", {"paper_ids": [str(UUID(int=1))], "exclude_paper_ids": [str(UUID(int=1))]}),
    ("RecommendPapers", {"paper_ids": [str(UUID(int=1)), str(UUID(int=1))]}),
    ("RecommendPapers", {"paper_ids": [str(UUID(int=1))], "exclude_paper_ids": [str(UUID(int=999))]}),
])
def test_source_tool_rejects_unsafe_or_invented_arguments(name, args):
    with pytest.raises(ApiProblem):
        asyncio.run(plan_action(request(), model(name, args)))
