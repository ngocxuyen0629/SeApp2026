import asyncio

from app.directions.schemas import FoundPaper, QueryItem
from app.papers.schemas import PaperMetadata
from evals import run_m6_live_followup as followup


def test_followup_drops_repeated_queries_without_reordering_new_ones():
    previous = [QueryItem(query="Zero-shot arithmetic")]
    proposed = [
        QueryItem(query="ZERO shot arithmetic"),
        QueryItem(query="arithmetic without worked examples"),
        QueryItem(query="GSM8K zero-shot reasoning"),
        QueryItem(query="arithmetic without worked examples"),
        QueryItem(query="  "),
    ]

    assert followup.new_queries(previous, proposed) == proposed[1:3]


def test_counterfactual_only_changes_verdict_for_a_router_that_searches(monkeypatch):
    case = next(case for case in followup.case_set() if case["id"] == "M6-R-008")
    reference = case["targets"][0]

    class Engine:
        model_factory = None

        def ordered_papers(self, state):
            return list(state["classified"].values())

        async def synthesize(self, state):
            if state["rounds"] == 1:
                return {"verdict": "NEEDS_REVIEW", "reasoning": "scope mismatch", "needs_more_search": True}
            return {"verdict": "CONTRADICTED", "reasoning": "zero-shot counterexample"}

        def route_after_synthesize(self, state):
            return "plan" if state["needs_more_search"] else "directions"

        async def search(self, state):
            match = ("new", None, PaperMetadata(source_provider="openalex", title=reference["title"]))
            return {"matches": [*state["matches"], match]}

        async def classify(self, state):
            return {"classified": {**state["classified"], "new": FoundPaper(
                provider="openalex", title=reference["title"], quote="Without worked examples."
            )}}

    async def plan(_factory, request):
        assert "first-round data" in request.profile_summary
        return [QueryItem(query="zero-shot GSM8K")]

    async def route(_client, _request, papers):
        assert len(papers) == 1
        return followup.STOP_ENOUGH

    monkeypatch.setattr(followup, "_generate_queries", plan)
    monkeypatch.setattr(followup, "clef_route", route)
    result = asyncio.run(followup.evaluate(case, Engine(), None))

    assert result["new_references"] == [reference["title"]]
    assert result["policies"]["current"]["verdict"] == "CONTRADICTED"
    assert result["policies"]["clef_flash"]["verdict"] == "NEEDS_REVIEW"
