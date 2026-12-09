import asyncio
import json

import httpx
import pytest
from pydantic import SecretStr

from app.directions import clef
from app.directions.schemas import DirectionItem, ExistingDirection


@pytest.mark.parametrize("failed", [False, True])
def test_only_clef_matches_to_eligible_saved_directions_are_removed(monkeypatch, failed):
    monkeypatch.setattr(clef.settings, "m6_direction_clef_enabled", True)
    monkeypatch.setattr(clef.settings, "cloudflare_account_id", "test-account")
    monkeypatch.setattr(clef.settings, "cloudflare_api_token", SecretStr("test-token"))
    existing = [
        ExistingDirection(title="Checkpoint pilot", research_question="Can pupils explain X?", method="Observe explanations."),
        ExistingDirection(title="Vague earlier proposal"),
    ]
    proposals = [
        DirectionItem(title=title, research_question="What happens?", method="Observe the class.")
        for title in ("Explicit duplicate", "Uncertain", "Invalid match")
    ]
    proposals.append(DirectionItem(title="Incomplete proposal", research_question="What should we study?"))

    def handle(request):
        payload = json.loads(request.content)
        assert request.url.path.endswith("/clef-flash")
        assert set(payload["questions"]) == {"N1", "N2", "N3"}
        assert "DUPLICATE_E2" not in payload["questions"]["N3"]["criteria"]
        if failed:
            return httpx.Response(503)
        return httpx.Response(200, json={"result": {"answers": {
            "N1": {"choice": "DUPLICATE_E1"},
            "N2": {"choice": "UNCERTAIN"},
            "N3": {"choice": "DUPLICATE_E2"},
        }}})

    client = httpx.AsyncClient
    monkeypatch.setattr(clef.httpx, "AsyncClient", lambda: client(transport=httpx.MockTransport(handle)))
    assert asyncio.run(clef.remove_duplicate_directions(existing, proposals, 5)) == (
        proposals if failed else proposals[1:]
    )


def test_no_saved_direction_skips_provider(monkeypatch):
    monkeypatch.setattr(clef.settings, "m6_direction_clef_enabled", True)
    monkeypatch.setattr(clef.settings, "cloudflare_account_id", "test-account")
    monkeypatch.setattr(clef.settings, "cloudflare_api_token", SecretStr("test-token"))

    def unexpected_client():
        pytest.fail("No saved direction to compare")

    monkeypatch.setattr(clef.httpx, "AsyncClient", unexpected_client)
    proposals = [DirectionItem(title="First proposal", research_question="What should we study?", method="Observe pupils.")]
    assert asyncio.run(clef.remove_duplicate_directions([], proposals, 5)) == proposals
