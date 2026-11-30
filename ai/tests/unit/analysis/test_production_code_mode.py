import asyncio

import httpx
from pydantic import SecretStr

from app.api import analysis
from app.core.config import settings
from app.main import app


def test_code_mode_flag_key_and_limit_cover_the_report(monkeypatch):
    async def run():
        body = {"question": "Compare", "benchmark": "Cityscapes", "papers": [
            {"id": "a", "title": "Atlas", "doi": "10.5555/a"},
            {"id": "b", "title": "Beacon", "doi": "10.5555/b"},
        ]}
        key = {"X-Service-Key": "eval-test-key"}
        full = asyncio.Event()
        released = asyncio.Event()
        started = []

        async def compare(request):
            started.append(request)
            if len(started) == 10:
                full.set()
            await released.wait()
            return {"rows": [], "evidence": [], "report": {"analysis": "Done"}}

        monkeypatch.setattr(settings, "clarification_service_key", SecretStr("eval-test-key"))
        monkeypatch.setattr(settings, "m4_code_mode_enabled", False, raising=False)
        monkeypatch.setattr(analysis, "compare_cached_papers", compare, raising=False)
        path = "/api/v1/papers/compare/code-mode"
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(base_url="http://fixture",
                                         transport=httpx.ASGITransport(app=app)) as client:
                assert (await client.post(path, json=body, headers=key)).status_code == 404
                monkeypatch.setattr(settings, "m4_code_mode_enabled", True)
                assert (await client.post(path, json=body)).status_code == 401
                requests = [asyncio.create_task(client.post(path, json=body, headers=key)) for _ in range(11)]
                try:
                    await asyncio.wait_for(full.wait(), timeout=2)
                    assert len(started) == 10
                    assert (await client.get("/health")).status_code == 200
                    assert len(started) == 10
                finally:
                    released.set()
                    responses = await asyncio.gather(*requests)
                assert len(started) == 11
                assert all(response.status_code == 200 for response in responses)

    asyncio.run(run())


def test_code_mode_reads_verified_cache_only_when_ranked_has_too_few_eligible_papers(monkeypatch):
    from app.analysis import comparison
    from app.analysis.code_mode import execute_program
    from app.core.fulltext_cache import CachedDocument

    def doc(name, benchmark):
        url = f"https://example.test/{name}"
        return CachedDocument(url, "fixture", 0, f"We introduce {name}.", [{
            "caption": f"Table 3: {benchmark} test results using single-scale inference.",
            "page": 3, "rows": [["Method", "mIoU (%)"], [name, "83.2"]],
        }])

    available = {"Atlas": doc("Atlas", "Cityscapes"), "Beacon": doc("Beacon", "Cityscapes"),
                 "Other": doc("Other", "BDD100K")}
    lookups = []
    plan_calls = []

    async def lookup(_doi, source_url):
        name = source_url.rsplit("/", 1)[-1]
        lookups.append(name)
        return available.get(name)

    async def compare(_question, documents, **kwargs):
        plan_calls.append(set(documents))
        reads = ', '.join(f'read("{key}", 1, "mIoU (%)", "Cityscapes", "single-scale inference")' for key in documents)
        program = f'result = rank(merge({reads}))'
        return execute_program(program, documents), program

    async def write(_question, _payload):
        return {"analysis": "Verified report"}

    async def run():
        missing = {"id": "Missing", "title": "Missing", "source_url": "https://example.test/Missing"}
        refs = {name: {"id": name, "title": name, "source_url": source.source_url}
                for name, source in available.items()}
        body = {"question": "Compare Cityscapes", "benchmark": "Cityscapes",
                "papers": [refs["Atlas"], refs["Other"]], "verified_papers": [missing, refs["Beacon"]]}
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(base_url="http://fixture", transport=httpx.ASGITransport(app=app)) as client:
                path = "/api/v1/papers/compare/code-mode"
                key = {"X-Service-Key": "eval-test-key"}
                response = await client.post(path, json=body, headers=key)
                assert response.status_code == 200, response.text
                assert {row["paper"] for row in response.json()["rows"]} == {"Atlas", "Beacon"}
                assert set(lookups) == {"Atlas", "Other", "Missing", "Beacon"}
                assert response.json()["verified_papers_used"] == ["Beacon"]
                lookups.clear()
                body["papers"] = [refs["Atlas"], refs["Beacon"]]
                body["verified_papers"] = [missing]
                response = await client.post(path, json=body, headers=key)
                assert response.status_code == 200, response.text
                assert set(lookups) == {"Atlas", "Beacon"}
                assert response.json()["verified_papers_used"] == []
        assert plan_calls == [{"Atlas", "Beacon"}, {"Atlas", "Beacon"}]

    monkeypatch.setattr(settings, "clarification_service_key", SecretStr("eval-test-key"))
    monkeypatch.setattr(settings, "m4_code_mode_enabled", True)
    monkeypatch.setattr(comparison, "lookup_document", lookup)
    monkeypatch.setattr(comparison, "compare_tables", compare)
    monkeypatch.setattr(comparison, "write_commentary", write)
    asyncio.run(run())
