"""M6 HTTP contract independent of the rest of the application."""
import asyncio
from uuid import uuid4

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from app.api import verification
from app.directions.schemas import VerifyGapResponse


def test_pdf_progress_reports_slow_transfer_and_clears_when_verification_finishes(monkeypatch):
    monkeypatch.setenv("SEAPP_SERVICE_KEY", "test-only-key")
    app = FastAPI()
    app.include_router(verification.router)
    run_id = str(uuid4())
    verify_url = "/api/v1/verification/gaps/verify"
    url = f"{verify_url}/{run_id}/progress"

    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            headers = {"X-Service-Key": "test-only-key", "X-Verification-Run": run_id}

            async def verify(req, *, progress):
                progress("finding_pdf")
                assert (await client.get(url, headers=headers)).json() == {"phase": "finding_pdf"}
                progress("downloading_pdf")
                assert (await client.get(url, headers=headers)).json() == {"phase": "downloading_pdf"}
                monkeypatch.setattr(verification, "monotonic", lambda: float("inf"))
                assert (await client.get(url, headers=headers)).json() == {"phase": "slow_pdf"}
                return VerifyGapResponse()

            monkeypatch.setattr(verification, "verify_gap", verify)
            assert (await client.get(url)).status_code == 401
            response = await client.post(verify_url, json={"gap": {"title": "Gap", "description": ""}}, headers=headers)
            assert response.status_code == 200
            assert (await client.get(url, headers=headers)).json() == {"phase": "validating"}

    asyncio.run(run())


def test_service_key_validation_and_safe_timeout(monkeypatch):
    monkeypatch.setenv('SEAPP_SERVICE_KEY', 'test-only-key')
    app = FastAPI()
    app.include_router(verification.router)
    calls = []
    async def verify(req):
        calls.append(req)
        raise HTTPException(504, 'Gap verification deadline exceeded')
    monkeypatch.setattr(verification, 'verify_gap', verify)
    body = {'gap': {'title': 'Gap', 'description': 'Description'}}
    url = '/api/v1/verification/gaps/verify'
    with TestClient(app) as client:
        assert client.post(url, json=body).status_code == 401
        assert client.post(url, json=body, headers={'X-Service-Key': 'wrong'}).status_code == 401
        assert not calls
        assert client.post(url, json={**body, 'maxPapers': 99}, headers={'X-Service-Key': 'test-only-key'}).status_code == 422
        response = client.post(url, json=body, headers={'X-Service-Key': 'test-only-key'})
        assert response.status_code == 504
        assert response.json() == {'error': 'M6_TIMEOUT', 'message': 'Gap verification deadline exceeded'}


def test_nullable_scores_are_preserved_over_http(monkeypatch):
    monkeypatch.setenv('SEAPP_SERVICE_KEY', 'test-only-key')
    app = FastAPI()
    app.include_router(verification.router)
    async def verify(req):
        return VerifyGapResponse(insufficient_evidence=True)
    monkeypatch.setattr(verification, 'verify_gap', verify)
    with TestClient(app) as client:
        response = client.post('/api/v1/verification/gaps/verify',
            json={'gap': {'title': 'Gap', 'description': 'Description'}},
            headers={'X-Service-Key': 'test-only-key'})
        assert response.status_code == 200
        assert response.json()['novelty'] is None
        assert response.json()['insufficientEvidence'] is True

def test_m6_error_categories_are_distinct(monkeypatch):
    from app.directions.service import _tool_call, _schema
    import asyncio
    async def verify(req):
        return await _tool_call(lambda **kw: (_ for _ in ()).throw(ValueError('private config')), 'test', _schema({}, []), '')
    monkeypatch.setenv('SEAPP_SERVICE_KEY', 'test-only-key')
    monkeypatch.setattr(verification, 'verify_gap', verify)
    app = FastAPI()
    app.include_router(verification.router)
    with TestClient(app) as client:
        r = client.post('/api/v1/verification/gaps/verify', json={'gap': {'title': 'Gap', 'description': 'Description'}}, headers={'X-Service-Key': 'test-only-key'})
        assert r.status_code == 503
        assert r.json()['error'] == 'M6_CONFIGURATION'
        assert 'private config' not in r.text
