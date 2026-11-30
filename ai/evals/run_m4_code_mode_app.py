"""Run the full Code Mode gold cases through the actual AI API and a disposable M3 cache."""

import asyncio
from datetime import datetime, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi.testclient import TestClient
from pydantic import SecretStr
import yaml

from app.core.config import settings
from app.core.fulltext_cache import store_document
from app.main import app
from evals.run_pipeline import HERE, run_case


async def seed_cache(cases):
    seeded = set()
    for case in cases:
        for paper in case["steps"][0]["body"]["papers"]:
            url = paper["source_url"]
            if url in seeded:
                continue
            tables = [{**table, "page": table.get("page")} for table in paper["tables"]]
            await store_document(url, paper.get("text", ""), tables, source_kind="fixture", doi=paper.get("doi"))
            seeded.add(url)


def main():
    suite = yaml.safe_load((HERE / "data" / "m4-code-mode.yaml").read_text(encoding="utf-8"))
    cases = [case for case in suite["cases"] if case["id"].endswith("-CODE")]
    started = datetime.now(timezone.utc)
    secret = uuid4().hex
    results = []
    with TemporaryDirectory(prefix="seapp-m4-app-eval-") as directory:
        settings.m4_code_mode_enabled = True
        settings.clarification_service_key = SecretStr(secret)
        with TestClient(app, raise_server_exceptions=False) as client:
            for case in cases:
                settings.fulltext_cache_path = Path(directory) / f"{case['id']}.sqlite"
                asyncio.run(seed_cache([case]))
                step = case["steps"][0]
                body = step["body"]
                first_check = step["checks"][0]["value"]
                gold = first_check["rows"] if isinstance(first_check, dict) else first_check
                request = {
                    "question": body["question"], "benchmark": gold[0]["benchmark"],
                    "papers": [{k: v for k, v in paper.items() if k not in {"tables", "text"}} for paper in body["papers"]],
                }
                api_step = {**step, "path": "/api/v1/papers/compare/code-mode", "body": request, "query": None}
                outcome = run_case({**case, "steps": [api_step]}, {"ai": client}, {"clarification": secret})
                results.append(outcome)
                print(case["id"], outcome["status"], flush=True)
    report = {"started_at": started.isoformat(), "suite_version": suite["version"], "cases": results}
    output = HERE / "results" / f"m4-code-mode-app-{started:%Y%m%dT%H%M%S%fZ}.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print("Report:", output)
    return int(any(result["status"] != "PASS" for result in results))


if __name__ == "__main__":
    raise SystemExit(main())
