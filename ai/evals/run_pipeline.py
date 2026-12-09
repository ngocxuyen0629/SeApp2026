"""Run SEApp component and pipeline evals against an explicit sandbox."""

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
from statistics import median
from time import perf_counter
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import yaml
from dotenv import dotenv_values

from app.analysis.key_findings import KeyFindingsRequest
from evals.evidence_judge import (
    DEFAULT_JUDGE_MODEL, analysis_input, build_evidence_judge, gap_generation_input, verification_input,
)
from evals.run_m2 import build_question_judge
from evals.summary_judge import build_summary_judge
from evals.run_m2 import run_case as run_m2_case


HERE = Path(__file__).resolve().parent
MISSING = object()
VARIABLE = re.compile(r"\$\{([a-zA-Z_][a-zA-Z_0-9]*)\}")
SECRET_FIELDS = {"accesstoken", "refreshtoken", "password", "apikey", "authorization"}


def lookup(value, path):
    if path in ("", "$"):
        return value
    for key in path.removeprefix("$.").split("."):
        if isinstance(value, dict) and key in value:
            value = value[key]
        elif isinstance(value, list) and key.isdecimal() and int(key) < len(value):
            value = value[int(key)]
        else:
            return MISSING
    return value


def expand(value, variables):
    if isinstance(value, dict):
        return {key: expand(item, variables) for key, item in value.items()}
    if isinstance(value, list):
        return [expand(item, variables) for item in value]
    if isinstance(value, str):
        match = VARIABLE.fullmatch(value)
        if match:
            return variables[match[1]]
        return VARIABLE.sub(lambda part: str(variables[part[1]]), value)
    return value


def redact(value):
    if isinstance(value, dict):
        return {key: redact(item) for key, item in value.items()
                if key.replace("_", "").casefold() not in SECRET_FIELDS}
    if isinstance(value, list):
        return [redact(item) for item in value]
    return value


def normalized_text(text):
    return " ".join(text.casefold().split())


def table_evidence_rows(quotes, spec):
    if not isinstance(quotes, list):
        return False
    source = normalized_text(spec["source"])
    cited_lines = set()
    for quote in quotes:
        text = quote.get("text") if isinstance(quote, dict) else None
        if isinstance(text, str) and normalized_text(text) in source:
            cited_lines.update(normalized_text(line).strip("| ") for line in text.splitlines())

    table_lines = [line for line in spec["source"].splitlines() if line.lstrip().startswith("|")]
    if not table_lines:
        return False
    columns = [normalized_text(cell) for cell in table_lines[0].strip().strip("|").split("|")]
    observed = set()
    for line in table_lines[2:]:
        if normalized_text(line).strip("| ") in cited_lines:
            method, *scores = [normalized_text(cell) for cell in line.strip().strip("|").split("|")]
            observed.update((method, column, score) for column, score in zip(columns[1:], scores))
    gold = {(normalized_text(row["method"]), normalized_text(row["column"]), normalized_text(row["score"]))
            for row in spec["rows"]}
    return bool(gold) and gold <= observed


def matches(actual, operation, expected):
    if operation == "exists":
        return (actual is not MISSING) is expected
    if actual is MISSING:
        return False
    if operation == "present":
        return actual is not None and (not isinstance(actual, (str, list, dict)) or bool(actual))
    if operation in {"eq", "ne"}:
        equal = type(actual) is type(expected) and actual == expected
        return equal if operation == "eq" else not equal
    if operation in {"contains", "not_contains"}:
        return isinstance(actual, (list, str, dict)) and (expected in actual) == (operation == "contains")
    if operation in {"one_of", "in_ref"}:
        return actual in expected if isinstance(expected, (list, str, dict)) else False
    if operation == "regex":
        return isinstance(actual, str) and re.search(expected, actual) is not None
    if operation == "json_eq":
        if not isinstance(actual, str):
            return False
        text = actual.strip()
        fence = re.fullmatch(r"```(?:json)?[ \t]*\r?\n(.*?)\r?\n```", text, flags=re.DOTALL | re.IGNORECASE)
        try:
            return matches(json.loads(fence[1] if fence else text), "eq", expected)
        except json.JSONDecodeError:
            return False
    if operation == "table_evidence_rows":
        return table_evidence_rows(actual, expected)
    if operation == "evidence_span":
        if not isinstance(actual, list):
            return False
        source = normalized_text(expected["source"])
        span = normalized_text(expected["span"])
        quotes = (normalized_text(quote["text"]) for quote in actual
                  if isinstance(quote, dict) and isinstance(quote.get("text"), str))
        return any(span in quote and quote in source for quote in quotes)
    if operation == "length_gte":
        return isinstance(actual, (str, list, dict)) and len(actual) >= expected
    if operation == "length_lte":
        return isinstance(actual, (str, list, dict)) and len(actual) <= expected
    if operation == "unique":
        return isinstance(actual, list) and len(actual) == len({
            json.dumps(item, sort_keys=True) for item in actual
        })
    if operation == "contains_record":
        return isinstance(actual, list) and any(
            isinstance(record, dict) and all(key in record and record[key] == item for key, item in expected.items())
            for record in actual
        )
    if operation == "gte":
        return isinstance(actual, (int, float)) and actual >= expected
    if operation == "lte":
        return isinstance(actual, (int, float)) and actual <= expected
    raise ValueError(f"Unknown check operator {operation}")


def read_response(response):
    if not response.content:
        return None
    try:
        return response.json()
    except ValueError:
        return response.text


def retrieval_metrics(data, spec):
    rows = lookup(data, spec["path"])
    if not isinstance(rows, list):
        raise ValueError("Retrieval path must point to an array")
    gold = {str(value).casefold().removeprefix("https://doi.org/") for value in spec["gold"]}
    k = spec["k"]
    seen = set()
    first_rank = None
    for index, row in enumerate(rows[:k], 1):
        value = str(lookup(row, spec["key"])).casefold().removeprefix("https://doi.org/")
        if value in gold:
            seen.add(value)
            if first_rank is None:
                first_rank = index
    return {"k": k, "gold_count": len(gold), "retrieved_count": len(rows), "hit_at_k": bool(seen),
            "recall_at_k": len(seen) / len(gold), "reciprocal_rank_at_k": 1 / first_rank if first_rank else 0}


def run_case(case, clients, service_keys=None, *, summary_judge=None, evidence_judge=None, judge_analysis=False):
    result = {"id": case["id"], "title": case.get("title"), "status": "PASS",
              "rubric": case.get("rubric", []), "steps": []}
    if control := case.get("evidence_control"):
        try:
            grade = evidence_judge(control["feature"], control["input"])
            failures = [] if grade["verdict"] == control["expected"] else [
                {"expected_verdict": control["expected"], "actual_verdict": grade["verdict"]},
            ]
            result["steps"].append({"name": "Grade fixed evidence", "evidence_judge": grade, "failures": failures})
            if failures:
                result["status"] = "FAIL"
        except (ValueError, KeyError, TypeError) as error:
            result.update(status="ERROR", reason=str(error))
        return result
    if control := case.get("summary_control"):
        try:
            if summary_judge is None:
                raise ValueError("This case requires a comparison judge.")
            grade = summary_judge(control["analysis"], control["sources"], control["rubric"])
            actual = "critical" if grade["critical_errors"] else "pass" if grade["passed"] else "missing"
            expected = control["expected"]
            entry = {"name": "Grade fixed summary", "response": {"analysis": control["analysis"]},
                     "summary_judge": grade, "failures": []}
            if actual != expected:
                result["status"] = "FAIL"
                entry["failures"].append({"expected_verdict": expected, "actual_verdict": actual})
            result["steps"].append(entry)
        except (ValueError, KeyError, TypeError) as error:
            result.update(status="ERROR", reason=str(error))
        return result
    if missing := set(step["service"] for step in case["steps"]) - clients.keys():
        return dict(result, status="SKIP", reason=f"No URL for {', '.join(sorted(missing))}")
    milestones = {
        item["milestone"]: "NOT_REACHED"
        for step in case["steps"]
        for item in (*step.get("checks", []), step.get("retrieval", {}))
        if item.get("milestone")
    }
    case_start = perf_counter()
    variables = {"run_id": str(uuid4())}
    try:
        for name, value in case.get("variables", {}).items():
            variables[name] = expand(value, variables)
        for name, parts in case.get("text_fixtures", {}).items():
            variables[name] = "\n\n".join(
                expand(part["text"], variables)
                for part in parts
                for _ in range(part.get("repeat", 1))
            )
        for step in case["steps"]:
            variables["step_id"] = str(uuid4())
            entry = {"name": step["name"], "service": step["service"]}
            result["steps"].append(entry)
            path = expand(step["path"], variables)
            if not path.startswith("/") or path.startswith("//") or "\\" in path:
                raise ValueError("Step path must be an absolute path on the configured service")
            headers = {}
            if step["service"] == "ai":
                keys = service_keys or {}
                key = keys.get("verification") if path.startswith("/api/v1/verification") else keys.get("clarification")
                if key:
                    headers["X-Service-Key"] = key
            elif token := variables.get("access_token"):
                headers["Authorization"] = f"Bearer {token}"
            client = clients[step["service"]]
            method = step.get("method", "GET")
            query = expand(step.get("query"), variables)
            body = expand(step.get("body"), variables)
            started = perf_counter()
            try:
                response = client.request(method, path, headers=headers, params=query, json=body)
                data = read_response(response)
            finally:
                entry["duration_ms"] = round((perf_counter() - started) * 1000, 1)
            entry.update(http_status=response.status_code, response=redact(data), failures=[])
            expected_status = step.get("status", 200)
            if response.status_code != expected_status:
                entry["failures"].append({"expected_status": expected_status, "actual_status": response.status_code})
                result["status"] = "ERROR" if response.status_code == 429 or response.status_code >= 500 else "FAIL"
                break
            for check in step.get("checks", []):
                actual = lookup(data, check["path"])
                expected = expand(check.get("value"), variables)
                passed = matches(actual, check["op"], expected)
                if name := check.get("milestone"):
                    milestones[name] = "PASS" if passed else "FAIL"
                if not passed:
                    entry["failures"].append({"path": check["path"], "op": check["op"],
                                              "expected": redact(expected), "actual": redact(actual) if actual is not MISSING else None,
                                              "missing": actual is MISSING})
            if "retrieval" in step:
                spec = expand(step["retrieval"], variables)
                entry["retrieval"] = retrieval_metrics(data, spec)
                if name := spec.get("milestone"):
                    milestones[name] = "PASS" if entry["retrieval"]["hit_at_k"] else "FAIL"
                if spec.get("require_hit") and not entry["retrieval"]["hit_at_k"]:
                    entry["failures"].append({"retrieval": "No gold work in top k."})
            feature = step.get("evidence_judge")
            if judge_analysis and path == "/api/v1/papers/analyze":
                feature = "m4"
            if feature:
                entry["rule_status"] = "FAIL" if entry["failures"] else "PASS"
                if feature == "m4":
                    payload = analysis_input(body, data)
                elif feature == "m5":
                    payload = gap_generation_input(body, data, expand(step["gap_criteria"], variables))
                else:
                    payload = verification_input(
                        body["gap"], data["verdict"], data["reasoningSummary"], data.get("knownLimitations", []), data["papers"],
                    )
                    entry["search_rounds"] = data.get("iterations")
                    payload["run_context"] = {
                        "original_evidence": body.get("gapEvidence", body.get("gap_evidence", [])),
                        "search_queries": data.get("queries", []),
                        "search_rounds": entry["search_rounds"],
                    }
                grade = entry["evidence_judge"] = evidence_judge(feature, payload)
                if grade["verdict"] != "PASS":
                    entry["failures"].append({"evidence_judge": grade["verdict"]})
            if "summary_judge" in step and not entry["failures"]:
                if summary_judge is None:
                    raise ValueError("This case requires a comparison judge.")
                sources = KeyFindingsRequest.model_validate(body).model_dump(include={"sources"})["sources"]
                grade = summary_judge(data["analysis"], sources, expand(step["summary_judge"], variables))
                entry["summary_judge"] = grade
                if not grade["passed"]:
                    entry["failures"].append({"summary_judge": "Missing required findings or critical errors."})
            if entry["failures"]:
                result["status"] = "FAIL"
                break
            for name, capture_path in step.get("capture", {}).items():
                actual = lookup(data, capture_path)
                if actual is MISSING:
                    raise ValueError(f"Missing capture path {capture_path}")
                variables[name] = actual
    except httpx.RequestError as error:
        result.update(status="ERROR", reason=type(error).__name__)
    except (ValueError, KeyError, TypeError) as error:
        result.update(status="ERROR", reason=str(error))
    if milestones:
        result["milestones"] = milestones
        result["progress_rate"] = sum(status == "PASS" for status in milestones.values()) / len(milestones)
    result["duration_ms"] = round((perf_counter() - case_start) * 1000, 1)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ai-url", default="http://127.0.0.1:18000")
    parser.add_argument("--backend-url", help="Explicit sandbox backend URL for stateful workflows")
    parser.add_argument("--suite", action="append", help="Run a named suite. Repeat to select multiple.")
    parser.add_argument("--case", help="Run a specific case ID")
    parser.add_argument("--mode", choices=("all", "contract", "live", "replay"), default="all")
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--label", help="Record the model or configuration label in the report")
    parser.add_argument("--judge-model", help=f"Judge override (default: {DEFAULT_JUDGE_MODEL})")
    parser.add_argument("--list", action="store_true", help="List matching cases without sending requests")
    parser.add_argument("--timeout", type=float, default=300, help="Timeout per request in seconds")
    args = parser.parse_args()
    if args.repeat < 1 or args.timeout <= 0:
        parser.error("Repeat and timeout must be positive")
    for endpoint in filter(None, (args.ai_url, args.backend_url)):
        url = urlsplit(endpoint)
        if (url.scheme not in {"http", "https"} or url.hostname not in {"localhost", "127.0.0.1", "::1"}
                or url.username or url.password or url.query or url.fragment or url.path not in ("", "/")):
            parser.error("Use a loopback sandbox URL with no credentials, query, or path")

    selected = []
    versions = {}
    for file in sorted((HERE / "data").glob("*.yaml")):
        dataset = yaml.safe_load(file.read_text(encoding="utf-8"))
        name = dataset.get("suite", file.stem)
        if args.suite and name not in args.suite:
            continue
        for case in dataset["cases"]:
            mode = case.get("mode", "live")
            if (not args.case or case["id"] == args.case) and (args.mode == "all" or args.mode == mode):
                selected.append((name, mode, case))
                versions[name] = dataset["version"]
    if not selected:
        parser.error("No matching eval cases")
    if args.list:
        for name, mode, case in selected:
            print(f"{name:22} {case['id']:16} {mode}")
        return 0

    local = dotenv_values(HERE.parents[1] / ".env", encoding="utf-8-sig")
    judge = build_question_judge(local, args.judge_model or DEFAULT_JUDGE_MODEL)
    summary_judge = build_summary_judge(local, args.judge_model or DEFAULT_JUDGE_MODEL)
    evidence_judge = build_evidence_judge(args.judge_model or DEFAULT_JUDGE_MODEL, local)
    key = os.environ.get("CLARIFICATION_SERVICE_KEY") or local.get("CLARIFICATION_SERVICE_KEY")
    internal_keys = {"clarification": key, "verification": os.environ.get("SEAPP_SERVICE_KEY") or local.get("SEAPP_SERVICE_KEY")}
    started = datetime.now(timezone.utc)
    clock = perf_counter()
    results = []
    with httpx.Client(base_url=args.ai_url, timeout=args.timeout) as ai, httpx.Client(
        base_url=args.backend_url or args.ai_url, timeout=args.timeout
    ) as backend:
        clients = {"ai": ai}
        if args.backend_url:
            clients["backend"] = backend
        for trial in range(1, args.repeat + 1):
            for suite, mode, case in selected:
                if suite == "m2-clarification":
                    ai.headers.update({"X-Service-Key": key} if key else {})
                    try:
                        result = run_m2_case(ai, case, allow_offline=False, judge=judge)
                    finally:
                        ai.headers.pop("X-Service-Key", None)
                else:
                    result = run_case(case, clients, internal_keys, summary_judge=summary_judge,
                                      evidence_judge=evidence_judge,
                                      judge_analysis=mode == "live" and suite in ("m4-analysis", "m4-fulltext"))
                result.update(suite=suite, mode=mode, trial=trial)
                results.append(result)
                print(f"{suite} {case['id']} [{trial}/{args.repeat}] {result['status']}", flush=True)
    status = Counter(row["status"] for row in results)
    per_suite = defaultdict(list)
    for result in results:
        per_suite[result["suite"]].append(result)
    summaries = {}
    for name, rows in per_suite.items():
        timers = [step["duration_ms"] for row in rows for step in row.get("steps", []) if "duration_ms" in step]
        by_case = defaultdict(list)
        for row in rows:
            by_case[row["id"]].append(row["status"])
        eligible = [outcomes for outcomes in by_case.values() if "SKIP" not in outcomes]
        retrieval = defaultdict(list)
        for row in rows:
            for step in row.get("steps", []):
                if metric := step.get("retrieval"):
                    retrieval[metric["k"]].append(metric)
        progress = [row["progress_rate"] for row in rows if "progress_rate" in row]
        all_repeats_passed = sum(all(state == "PASS" for state in outcomes) for outcomes in eligible)
        summaries[name] = {"counts": dict(Counter(row["status"] for row in rows)),
                           "median_step_ms": median(timers) if timers else None,
                           "all_repeats_passed_cases": all_repeats_passed,
                           "all_repeats_pass_rate": all_repeats_passed / len(eligible) if eligible else None,
                           "evaluated_cases": len(eligible),
                           "mean_progress_rate": sum(progress) / len(progress) if progress else None,
                           "retrieval": {k: {
                               "queries": len(metrics),
                               "hit_rate": sum(m["hit_at_k"] for m in metrics) / len(metrics),
                               "mean_recall": sum(m["recall_at_k"] for m in metrics) / len(metrics),
                               "mrr": sum(m["reciprocal_rank_at_k"] for m in metrics) / len(metrics),
                           } for k, metrics in retrieval.items()}}
    report = {"started_at": started.isoformat(), "duration_ms": round((perf_counter() - clock) * 1000, 1),
              "label": args.label, "dataset_versions": versions, "repeats": args.repeat,
              "summary": dict(status), "suites": summaries, "cases": results}
    output = HERE / "results" / f"pipeline-{started:%Y%m%dT%H%M%S%fZ}-{uuid4().hex[:12]}.json"
    output.parent.mkdir(exist_ok=True)
    with output.open("x", encoding="utf-8") as file:
        json.dump(report, file, ensure_ascii=False, indent=2)
    print(f"{dict(status)}\nReport: {output}")
    return 2 if status["ERROR"] else int(bool(status["FAIL"]))


if __name__ == "__main__":
    raise SystemExit(main())
