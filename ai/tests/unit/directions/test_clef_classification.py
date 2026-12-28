import asyncio
import json

import httpx
import pytest
from pydantic import SecretStr

from app.directions import clef_classification, service
from app.directions.schemas import FoundPaper, GapInput, VerifyGapRequest
from app.papers.schemas import PaperMetadata


def paper(key, abstract=None):
    return PaperMetadata(source_provider="eval", external_id=key, title=key, abstract_text=abstract)


def request():
    return VerifyGapRequest(gap=GapInput(
        title="No classifier on CIFAR-100 uses four-bit weights.", description=""
    ))


@pytest.mark.parametrize("invalid", [False, True])
def test_clef_requires_matching_scope_and_copies_verbatim_evidence(monkeypatch, invalid):
    monkeypatch.setattr(clef_classification.settings, "cloudflare_account_id", "test-account")
    monkeypatch.setattr(clef_classification.settings, "cloudflare_api_token", SecretStr("test-token"))
    exact = "On CIFAR-100, we evaluated a classifier using four-bit weights."
    mismatch = "On CIFAR-100, we evaluated a classifier using four-bit activations."

    def handle(call):
        payload = json.loads(call.content)
        assert call.url.path.endswith("/clef-flash")
        assert set(payload["questions"]) == {"P1_quote", "P1_scope", "P1_setup", "P2_quote", "P2_scope", "P2_setup"}
        return httpx.Response(200, json={"result": {"answers": {
            "P1_quote": {"choice": "S1"},
            "P1_scope": {"choice": "DISAGREES_WITH_GAP"},
            "P1_setup": {"choice": "SETUP_CONFIRMED"},
            "P2_quote": {"choice": "fabricated" if invalid else "S1"},
            "P2_scope": {"choice": "DISAGREES_WITH_GAP"},
            "P2_setup": {"choice": "SETUP_INCOMPLETE"},
        }}})

    real_client = httpx.AsyncClient
    monkeypatch.setattr(clef_classification.httpx, "AsyncClient",
                        lambda: real_client(transport=httpx.MockTransport(handle)))
    result = asyncio.run(clef_classification.classify_papers_with_clef(request(), [
        ("matched", paper("matched", exact)), ("different", paper("different", mismatch)),
        ("empty", paper("empty")),
    ]))
    if invalid:
        assert result is None
        return
    assert (result["matched"].stance, result["matched"].quote) == ("CONTRADICTING", exact)
    assert (result["different"].stance, result["different"].quote) == ("CONTEXTUAL", mismatch)
    assert (result["empty"].stance, result["empty"].quote) == ("CONTEXTUAL", None)


def test_clef_sends_all_batches_before_any_response(monkeypatch):
    monkeypatch.setattr(clef_classification.settings, "cloudflare_account_id", "test-account")
    monkeypatch.setattr(clef_classification.settings, "cloudflare_api_token", SecretStr("test-token"))
    papers = {
        f"paper-{i}": paper(f"paper-{i}", f"Study {i} evaluated CIFAR-100 with four-bit weights.")
        for i in range(17)
    }
    batch_sizes = []

    async def run():
        all_requests_started = asyncio.Event()

        async def handle(call):
            payload = json.loads(call.content)
            paper_ids = json.loads(payload["state"])["papers"]
            batch_sizes.append(len(paper_ids))
            if len(batch_sizes) == 3:
                all_requests_started.set()
            # A sequential sender cannot pass this barrier.
            await asyncio.wait_for(all_requests_started.wait(), timeout=2)
            answers = {}
            for key in paper_ids:
                answers[f"{key}_quote"] = {"choice": "S1"}
                answers[f"{key}_setup"] = {"choice": "SETUP_CONFIRMED"}
                answers[f"{key}_scope"] = {"choice": "DISAGREES_WITH_GAP"}
            return httpx.Response(200, json={"result": {"answers": answers}})

        real_client = httpx.AsyncClient
        monkeypatch.setattr(clef_classification.httpx, "AsyncClient",
                            lambda: real_client(transport=httpx.MockTransport(handle)))
        return await clef_classification.classify_papers_with_clef(request(), list(papers.items()))

    result = asyncio.run(run())
    assert sorted(batch_sizes) == [1, 8, 8]
    assert result is not None
    assert {key: found.quote for key, found in result.items()} == {
        key: item.abstract_text for key, item in papers.items()
    }


@pytest.mark.parametrize("clef_succeeds", [True, False])
def test_clef_replaces_only_new_paper_calls_or_falls_back(monkeypatch, clef_succeeds):
    monkeypatch.setattr(service.settings, "m6_clef_classification_enabled", True)
    outcomes = []
    previous = FoundPaper(provider="eval", title="saved")
    current = FoundPaper(provider="eval", title="new")
    candidate = paper("new")

    async def clef(req, papers):
        outcomes.append("clef")
        assert papers == [("new", candidate)]
        return {"new": current} if clef_succeeds else None

    async def terra(factory, req, submitted):
        outcomes.append("terra")
        assert submitted == candidate
        return current

    monkeypatch.setattr(service, "classify_papers_with_clef", clef)
    monkeypatch.setattr(service, "_classify", terra)
    result = asyncio.run(service.VerificationEngine(None, None).classify({
        "req": request(), "matches": [("saved", None, paper("saved")), ("new", None, candidate)],
        "classified": {"saved": previous},
    }))
    assert result["classified"] == {"saved": previous, "new": current}
    assert outcomes == (["clef"] if clef_succeeds else ["clef", "terra"])

@pytest.mark.parametrize("invalid", [False, True])
def test_relevance_filter_uses_one_choice_per_paper_and_rejects_partial_batches(monkeypatch, invalid):
    monkeypatch.setattr(clef_classification.settings, "cloudflare_account_id", "test-account")
    monkeypatch.setattr(clef_classification.settings, "cloudflare_api_token", SecretStr("test-token"))
    calls = []

    def handle(call):
        payload = json.loads(call.content)
        assert call.url.path.endswith("/clef-flash")
        assert payload["model"] == "clef-flash"
        papers = json.loads(payload["state"])["papers"]
        assert set(papers) == set(payload["questions"])
        assert set(payload["questions"]["P1"]["criteria"]) == {"DIRECT", "RELATED", "OFF_TOPIC", "UNKNOWN"}
        calls.append(len(papers))
        answers = {key: {"choice": "DIRECT"} for key in papers}
        if invalid and len(calls) == 2:
            answers.pop("P1")
        return httpx.Response(200, json={"result": {"answers": answers}})

    real_client = httpx.AsyncClient
    monkeypatch.setattr(clef_classification.httpx, "AsyncClient",
                        lambda: real_client(transport=httpx.MockTransport(handle)))
    candidates = [(str(i), paper(str(i), "A study of four-bit classifiers.")) for i in range(17)]
    candidates.extend([
        ("missing", paper("missing")),
        ("blank", paper("blank", "  ")),
        ("notice", paper("notice", "Contains fulltext : 18571.pdf (Publisher's version) (Open Access)")),
    ])
    labels = asyncio.run(clef_classification.filter_papers_with_clef(request(), candidates))

    assert calls == [16, 1]
    expected = {str(i): "DIRECT" for i in range(17)}
    expected.update(missing="UNKNOWN", blank="UNKNOWN", notice="UNKNOWN")
    assert labels == (None if invalid else expected)
