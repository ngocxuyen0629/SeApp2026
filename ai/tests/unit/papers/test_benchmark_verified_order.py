import asyncio
import json

import httpx
import pytest
from pydantic import SecretStr

from app.papers import benchmark_search as flow
from app.papers.benchmark_models import BenchmarkPlan


PLAN = BenchmarkPlan(name="CIFAR-10", seed_title="Original benchmark",
                     task="Image classification on the original CIFAR-10 test set",
                     terms=["image classification"], metrics=["accuracy", "test error"])


def paper(key, title, abstract=""):
    return flow.row_from({"paperId": key, "title": title, "abstract": abstract})


def examples():
    return [
        paper("wasserstein", "Improved Training of Wasserstein GANs",
              "We evaluate on the CIFAR-10 test set for image generation. Our Inception Score is 7.86. "
              "Image classification models provide features for evaluation."),
        paper("feature-matching", "Improved Techniques for Training GANs",
              "We report CIFAR-10 image classification test error with 4,000 labeled training images."),
        paper("score-model", "Generative Modeling by Estimating Gradients of the Data Distribution",
              "Our experiments use the CIFAR-10 test set to evaluate generated image quality. "
              "Our FID is 25.32, using an image classification model as feature extractor."),
        paper("classifier", "Paper about image classification",
              "We report 91.6% accuracy on the CIFAR-10 test set for image classification."),
    ]


def test_code_accepts_owned_result_and_clef_resolves_ambiguous(monkeypatch):
    rows = examples()
    calls, snapshots = [], []

    async def judge(client, batch, instruction, criteria):
        calls.extend(row["id"] for row in batch)
        return {row["id"]: ("reports_results" if row["id"] == "feature-matching" else "other", None)
                for row in batch}

    monkeypatch.setattr(flow.models, "decide", judge)
    asyncio.run(flow.verify(None, PLAN, rows, lambda candidates, verified, *_:
        snapshots.append(([r["id"] for r in candidates], [r["id"] for r in verified]))))

    assert calls == ["wasserstein", "feature-matching", "score-model"]
    assert snapshots[0][1] == ["classifier"]
    assert snapshots[-1] == ([r["id"] for r in rows], ["feature-matching", "classifier"])


def test_ambiguous_ownership_split_and_linked_metric_go_to_clef(monkeypatch):
    rows = [
        paper("alternate", "CIFAR image classification",
              "Our image classification experiments on the CIFAR-10 test set use only a subset of 500 images. "
              "We report accuracy of 92%."),
        paper("cited", "CIFAR image classification",
              "We reproduce numbers from previous work. The CIFAR-10 test set achieves 92% accuracy."),
        paper("mixed", "CIFAR image classification",
              "We evaluate on the CIFAR-10 test set and report 91.6% accuracy on CIFAR-100."),
        paper("val", "CIFAR image classification",
              "We evaluate image classification models on the CIFAR-10 validation set and report 91.6% accuracy."),
        paper("variant", "CIFAR image classification",
              "We report 91.6% accuracy on the CIFAR-10-C test set for image classification."),
        paper("unscoped", "CIFAR image classification",
              "We define the CIFAR-10 test set as 10,000 images. We report accuracy of 91.6%."),
        paper("third-party", "CIFAR image classification",
              "We compare against Smith, who evaluated on the CIFAR-10 test set and reported 92.0% accuracy."),
        paper("quoted", "CIFAR image classification",
              'Smith wrote, "we report 92.0% accuracy on the CIFAR-10 test set."'),
        paper("wrong-task", "CIFAR image classification",
              "We report 92.0% accuracy on the CIFAR-10 test set for membership inference."),
        paper("filtered", "CIFAR image classification",
              "We report 92.0% accuracy on the CIFAR-10 test set after removing every ambiguous example."),
        paper("generator-generic", "CIFAR image classification",
              "We evaluate our generator on the CIFAR-10 test set and report 94% accuracy."),
        paper("leakage", "CIFAR image classification",
              "We use membership inference to study training-set leakage. "
              "We achieve 98% accuracy on the CIFAR-10 test set."),
    ]
    sent = []

    async def judge(client, batch, instruction, criteria):
        sent.extend(row["id"] for row in batch)
        return {row["id"]: ("other", None) for row in batch}

    monkeypatch.setattr(flow.models, "decide", judge)
    confirmed = []
    asyncio.run(flow.verify(None, PLAN, rows, lambda candidates, verified, *_: confirmed.extend(verified)))
    assert sent == [row["id"] for row in rows]
    assert confirmed == []


def test_clef_cannot_confirm_generation_score_as_classification(monkeypatch):
    rows = examples()[:3]
    rows[1]["abstract"] += " The generated images also have an Inception Score of 8.09."
    rows.append(paper("mixed-method", "CIFAR image classification",
                      "We achieve an accuracy of 93.1% on the original CIFAR-10 test set using our "
                      "learned representations. Our auxiliary generator obtains FID of 29.7."))

    async def judge(client, batch, instruction, criteria):
        return {row["id"]: ("reports_results", None) for row in batch}

    monkeypatch.setattr(flow.models, "decide", judge)
    decisions = []
    asyncio.run(flow.verify(None, PLAN, rows, lambda candidates, verified, *_:
        decisions.append(([r["id"] for r in candidates], [r["id"] for r in verified]))))
    assert decisions[-1] == ([r["id"] for r in rows], ["feature-matching", "mixed-method"])


@pytest.mark.parametrize("timeout", [False, True])
def test_langgraph_publishes_stable_union_and_keeps_citations_and_sota(monkeypatch, timeout):
    rows = examples()
    seed = paper("seed", PLAN.seed_title)
    candidate_order = [flow.title_key(row["title"]) for row in rows]
    pool = dict(zip(candidate_order, rows, strict=True))
    tasks = []

    async def judge(client, batch, instruction, criteria):
        tasks.append("clef")
        return {row["id"]: ("reports_results" if row["id"] == "feature-matching" else "other", None)
                for row in batch}

    async def no_rerank(*args):
        tasks.append("rerank")
        return ["Paper about image classification"]

    async def protocol(*args):
        return []

    async def references(*args):
        return {"feature-matching": ["classifier"]}

    async def leader_search(client, pdf, plan, seed, cutoff, state):
        tasks.append("sota")
        state["sota"].status = "not_found"

    async def recommend(client, plan, seed, order, pool, cutoff):
        tasks.append("recommend")
        assert [r["id"] for r in order] == ["feature-matching", "classifier"]
        if timeout:
            await asyncio.Event().wait()
        return []

    client_type = httpx.AsyncClient
    transport = httpx.MockTransport(lambda _: httpx.Response(500))
    monkeypatch.setattr(flow.httpx, "AsyncClient", lambda **kwargs: client_type(transport=transport, **kwargs))
    monkeypatch.setattr(flow.settings, "cloudflare_account_id", "fixture")
    monkeypatch.setattr(flow.settings, "cloudflare_api_token", SecretStr("fixture"))
    if timeout:
        monkeypatch.setattr(flow, "_RUN_SECONDS", 1.0)
    monkeypatch.setattr(flow.models, "propose", lambda *_: asyncio.sleep(0, [PLAN]))
    monkeypatch.setattr(flow, "seed_for", lambda *_: asyncio.sleep(0, seed))
    monkeypatch.setattr(flow, "retrieve", lambda *_: asyncio.sleep(0, (candidate_order, pool)))
    monkeypatch.setattr(flow.models, "nominate", lambda *_: asyncio.sleep(0, []))
    monkeypatch.setattr(flow.models, "rank_papers", no_rerank)
    monkeypatch.setattr(flow.models, "protocol", protocol)
    monkeypatch.setattr(flow.models, "decide", judge)
    monkeypatch.setattr(flow, "get_recommendations", recommend)
    monkeypatch.setattr(flow, "references", references)
    monkeypatch.setattr(flow, "_search_sota", leader_search)
    monkeypatch.setattr(flow, "_read_full_text", lambda *_: asyncio.sleep(0))

    result = asyncio.run(flow.benchmark_search(flow.BenchmarkSearchRequest(query="Image classification")))

    assert result.verified == result.ranked == ["feature-matching", "classifier"]
    assert [r.external_id for r in result.candidates] == [r["id"] for r in rows]
    assert result.sota[0].status == "not_found"
    assert "clef" in tasks and "sota" in tasks and "recommend" in tasks and "rerank" not in tasks
    entry = next(r for r in result.candidates if r.external_id == "feature-matching")
    assert json.loads(entry.metadata_json)["m3Benchmarks"][0]["references"] == ["classifier"]
