"""Run M2 evals, then use the report's manual criteria to review the replies."""

import argparse
from collections import Counter
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from time import perf_counter
import unicodedata
from uuid import uuid4

import httpx
import yaml
from dotenv import dotenv_values


HERE = Path(__file__).resolve().parent
DATASET = HERE / "data" / "m2-clarification.yaml"
MISSING = object()


def read_path(state, path):
    for key in path.split("."):
        if not isinstance(state, dict) or key not in state:
            return MISSING
        state = state[key]
    return state


def normalize(value):
    return unicodedata.normalize("NFC", value).casefold()


def check_state(state, expected):
    failures = []
    for path, condition in expected.items():
        actual = read_path(state, path)
        matched = actual is not MISSING
        if matched and isinstance(condition, dict):
            for operator, operand in condition.items():
                if operator == "not_equals":
                    matched &= actual != operand
                elif operator == "one_of":
                    matched &= actual in operand
                elif operator == "present":
                    matched &= bool(actual.strip() if isinstance(actual, str) else actual) == operand
                elif operator == "same_as":
                    matched &= actual == read_path(state, operand)
                elif operator == "contains_any":
                    matched &= isinstance(actual, str) and any(
                        normalize(term) in normalize(actual) for term in operand
                    )
                elif operator in {"contains", "excludes"}:
                    matched &= isinstance(actual, str) and all(
                        (normalize(term) in normalize(actual)) == (operator == "contains")
                        for term in operand
                    )
                else:
                    raise ValueError(f"Unknown eval operator: {operator}")
        elif matched:
            matched = type(actual) is type(condition) and actual == condition
        if not matched:
            failures.append({
                "path": path,
                "expected": condition,
                "actual": None if actual is MISSING else actual,
                "missing_path": actual is MISSING,
            })
    return failures


def run_case(client, case, *, allow_offline):
    session_id = str(uuid4())
    collection = f"/api/v1/clarification/projects/{uuid4()}/sessions"
    session = f"{collection}/{session_id}"
    result = {
        "id": case["id"],
        "group": case["group"],
        "status": "PASS",
        "manual": {**case["manual"], "status": "PENDING"},
        "steps": [],
    }

    try:
        response = client.post(collection, json={
            "sessionId": session_id,
            "originalIdea": case["steps"][0]["text"],
        })
        response.raise_for_status()
        state = response.json()
        result["offline"] = state["offline"]
        if state["offline"] and not allow_offline:
            raise ValueError("M2 is offline. Use --allow-offline only for a smoke test.")

        for number, step in enumerate(case["steps"], start=1):
            # The scripted user only reveals an answer after the preceding question matches.
            if failures := check_state(state, step.get("reveal_if", {})):
                result.update(status="FAIL", blocked_step={"number": number, "failures": failures})
                break
            if "text" in step:
                route = "turns"
                payload = {"text": step["text"], "clientTurnId": str(uuid4())}
                entry = {"user": step["text"]}
            else:
                if result["status"] == "FAIL":
                    result["skipped_action"] = step["action"]
                    break
                route = "actions"
                payload = {
                    "action": step["action"],
                    "commandId": str(uuid4()),
                    "profileVersion": state["profile"]["version"],
                }
                entry = {"action": step["action"]}

            result["steps"].append(entry)
            started = perf_counter()
            try:
                response = client.post(f"{session}/{route}", json={
                    **payload, "expectedRevision": state["revision"],
                })
                response.raise_for_status()
            finally:
                entry["duration_ms"] = round((perf_counter() - started) * 1000, 1)
            state = response.json()
            entry["state"] = state
            if state["pendingTurn"] or state["runStatus"] in {"FAILED", "PAUSED", "PROCESSING"}:
                raise ValueError("M2 returned an unfinished turn.")
            entry["failures"] = check_state(state, step["expect"])
            if entry["failures"]:
                result["status"] = "FAIL"
    except httpx.HTTPStatusError as error:
        result.update(status="ERROR", error=f"HTTP {error.response.status_code}")
    except httpx.RequestError as error:
        result.update(status="ERROR", error=type(error).__name__)
    except (ValueError, KeyError, TypeError) as error:
        result.update(status="ERROR", error=str(error))
    return result


def main():
    parser = argparse.ArgumentParser(
        description=__doc__,
        epilog="Uses CLARIFICATION_SERVICE_KEY and AI_PORT from the environment or repo .env.",
    )
    parser.add_argument("--base-url", help="AI service URL, default http://localhost:<AI_PORT>")
    parser.add_argument("--case", help="Run one case, e.g. M2-010")
    parser.add_argument("--allow-offline", action="store_true", help="Allow the offline smoke mode")
    args = parser.parse_args()
    dataset = yaml.safe_load(DATASET.read_text(encoding="utf-8"))
    cases = [case for case in dataset["cases"] if not args.case or case["id"] == args.case]
    if not cases:
        parser.error(f"No case matches {args.case!r}")
    settings = dotenv_values(HERE.parents[1] / ".env")
    key = os.environ.get("CLARIFICATION_SERVICE_KEY") or settings.get("CLARIFICATION_SERVICE_KEY")
    if not key:
        parser.error("Set CLARIFICATION_SERVICE_KEY to the AI service key.")
    port = os.environ.get("AI_PORT") or settings.get("AI_PORT") or "8000"
    base_url = args.base_url or f"http://localhost:{port}"
    started = datetime.now(timezone.utc)
    results = []
    with httpx.Client(base_url=base_url, headers={"X-Service-Key": key}, timeout=150) as client:
        for case in cases:
            result = run_case(client, case, allow_offline=args.allow_offline)
            results.append(result)
            print(f"{result['id']} {result['status']}", flush=True)
    summary = Counter(result["status"] for result in results)
    report = {
        "started_at": started.isoformat(),
        "dataset_version": dataset["version"],
        "summary": dict(summary),
        "cases": results,
    }
    output = HERE / "results" / f"m2-{started:%Y%m%dT%H%M%S%fZ}.json"
    output.parent.mkdir(exist_ok=True)
    with output.open("x", encoding="utf-8") as file:
        json.dump(report, file, ensure_ascii=False, indent=2)
        file.write("\n")
    print(f"Automatic checks: {summary['PASS']} PASS, {summary['FAIL']} FAIL, {summary['ERROR']} ERROR")
    print(f"Report: {output}")
    return 2 if summary["ERROR"] else int(bool(summary["FAIL"]))


if __name__ == "__main__":
    raise SystemExit(main())
