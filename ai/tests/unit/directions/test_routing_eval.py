import asyncio

import httpx
from pydantic import SecretStr

from app.core.config import settings
from app.directions.schemas import FoundPaper, GapInput, VerifyGapRequest
from app.directions.service import VerificationEngine
from evals.run_m6_routing import SEARCH_AGAIN, STOP_ENOUGH, STOP_UNCLEAR, clef_route, current_route, summarize


def test_current_route_keeps_empty_search_and_model_flag_distinct(monkeypatch):
    async def synthesis(self, state):
        return {"verdict": "NEEDS_REVIEW", "needs_more_search": True}

    monkeypatch.setattr(VerificationEngine, "synthesize", synthesis)
    request = VerifyGapRequest(gap=GapInput(title="Gap", description=""))

    assert asyncio.run(current_route(request, [], None)) == STOP_UNCLEAR
    assert asyncio.run(current_route(request, [FoundPaper(provider="test", title="Paper")], None)) == SEARCH_AGAIN


def test_clef_reads_the_typed_choice(monkeypatch):
    monkeypatch.setattr(settings, "cloudflare_account_id", "test-account")
    monkeypatch.setattr(settings, "cloudflare_api_token", SecretStr("test-token"))

    def respond(request):
        assert request.url.path.endswith("/@cf/cloudflare/clef-flash")
        return httpx.Response(200, json={"result": {"answers": {"route": {"choice": SEARCH_AGAIN}}}})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            request = VerifyGapRequest(gap=GapInput(title="Gap", description=""))
            return await clef_route(client, request, [])

    assert asyncio.run(run()) == SEARCH_AGAIN


def test_routing_metrics_separate_misses_unsupported_stops_and_provider_errors():
    cases = [
        {"id": "miss", "expected": SEARCH_AGAIN, "results": {"model": {"route": STOP_ENOUGH, "seconds": 1}}},
        {"id": "extra", "expected": STOP_UNCLEAR, "results": {"model": {"route": SEARCH_AGAIN, "seconds": 2}}},
        {"id": "error", "expected": STOP_ENOUGH, "results": {"model": {"error": "HTTPStatusError"}}},
    ]

    report = summarize(cases, "model")

    assert report["missed_search"] == ["miss"]
    assert report["unsupported_stop"] == ["miss"]
    assert report["unnecessary_search"] == ["extra"]
    assert report["errors"] == ["error"]
    assert report["mean_seconds"] == 1.5
