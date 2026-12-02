"""Replay the M3 SOTA HTTP route against frozen discovery inputs and the live extractor."""

from datetime import date
from time import perf_counter
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr


def replay_client():
    from app.api import papers

    app = FastAPI()
    app.include_router(papers.router)
    return TestClient(app, raise_server_exceptions=False)


def replay_case(case, run_case, client):
    from app.papers import benchmark_search as flow

    fixture = case["sota_replay"]
    plan = flow.models.BenchmarkPlan.model_validate(fixture["plan"])
    origin = fixture["origin"]
    rows = fixture["papers"]
    requests = []
    extraction_calls = []
    real_full_text = flow._read_full_text
    real_search = flow._search_sota
    real_extract = flow.models._json

    async def fixed_scope(profile):
        return [profile]

    async def propose(_profile):
        return [plan]

    async def catalog_discover(_client, plans):
        return plans

    async def confirm_origin(_client, candidates, _instruction, criteria, **_options):
        assert "introduces" in criteria
        return {row["id"]: ("introduces", None) for row in candidates
                if row["id"] == origin["paperId"] and row["title"] == origin["title"]}

    async def index(_client, method, route, *, params, body):
        requests.append({"route": route, "params": {key: value for key, value in params.items() if key != "fields"}})
        request = httpx.Request(method, f"https://api.semanticscholar.org{route}")
        if route == "/graph/v1/paper/batch":
            assert method == "POST" and params["fields"] == "references.paperId"
            edges = {row["paperId"] for row in rows if row.get("cites_origin")}
            payload = [{"paperId": pid, "references": [{"paperId": origin["paperId"]}] if pid in edges else []}
                       for pid in body["ids"]]
            return httpx.Response(200, json=payload, request=request)
        assert method == "GET" and body is None
        if route == "/graph/v1/paper/search/match":
            assert params["query"] == origin["title"]
            data = [origin]
        elif route == "/graph/v1/paper/search/bulk":
            start, end = params["publicationDateOrYear"].split(":")
            evidence_flag = "indexed_by_name" if params["sort"] == "publicationDate:desc" else "cites_origin"
            data = [row for row in rows if row.get(evidence_flag)
                    and start <= row["publicationDate"] <= end]
        else:
            raise AssertionError(f"Unexpected index route {route}")
        return httpx.Response(200, json={"data": data}, request=request)

    async def bibliography(*_args, **_kwargs):
        # The bibliography ranking is evaluated separately from this SOTA stage.
        return None

    async def full_text(row, plan, client, arxiv_lane, **options):
        if row["pdf_urls"] or row.get("arxiv_id"):
            return await real_full_text(row, plan, client, arxiv_lane, **options)
        return None

    async def search(client, pdf_client, plan, seed, cutoff, state):
        return await real_search(client, pdf_client, plan, seed, cutoff, state, today=date.fromisoformat(fixture["as_of"]))

    async def extract(prompt, data, **options):
        started = perf_counter()
        response = await real_extract(prompt, data, **options)
        results = response.get("results")
        extraction_calls.append({
            "duration_ms": round((perf_counter() - started) * 1000),
            "source_counts": {pid: sum(bool(text) for text in paper["sources"]) for pid, paper in data["papers"].items()},
            "model": options.get("model"),
            "returned_results": len(results) if isinstance(results, list) else None,
            "observations": [{field: item.get(field) for field in
                              ("paper_id", "model", "metric", "split", "protocol", "score", "unit", "source", "quote", "protocol_quote")}
                             for item in results[:48] if isinstance(item, dict)] if isinstance(results, list) else [],
        })
        return response

    service_key = "m3-sota-replay"
    with (
        patch.object(flow.models, "search_profiles", fixed_scope),
        patch.object(flow.models, "propose", propose),
        patch.object(flow.catalog, "discover", catalog_discover),
        patch.object(flow.models, "decide", confirm_origin),
        patch.object(flow.models, "_json", extract),
        patch.object(flow._scholar, "request", index),
        patch.object(flow, "_group", bibliography),
        patch.object(flow, "_read_full_text", full_text),
        patch.object(flow, "_search_sota", search),
        patch.object(flow.settings, "cloudflare_account_id", "replay"),
        patch.object(flow.settings, "cloudflare_api_token", SecretStr("replay")),
        patch.object(flow.settings, "clarification_service_key", SecretStr(service_key)),
    ):
        outcome = run_case(case, {"ai": client}, {"clarification": service_key})
    outcome["index_requests"] = requests
    outcome["extraction_calls"] = extraction_calls
    return outcome
