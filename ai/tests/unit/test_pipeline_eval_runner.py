import json

import httpx
import pytest
import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.analysis import extraction
from app.api.analysis import router as analysis_router
from app.gaps.schemas import GenerateGapsRequest
from evals.run_pipeline import HERE, matches, run_case


@pytest.mark.parametrize("suites", [
    ("m2-clarification",),
    ("m3-search", "m3-benchmark-paper-search", "m3-profile-search"),
    ("m4-summary-quality",),
    ("m5-gaps",),
    ("m6-validate",),
])
def test_each_milestone_has_at_least_fifteen_distinct_live_cases(suites):
    ids = []
    for suite in suites:
        dataset = yaml.safe_load((HERE / "data" / f"{suite}.yaml").read_text(encoding="utf-8"))
        ids.extend(case["id"] for case in dataset["cases"] if case.get("mode", "live") == "live")
    assert len(ids) == len(set(ids)) >= 15


@pytest.mark.parametrize(("quote", "expected"), [
    ("| AFA-DLA (Ours) | 85.14 | 83.58 |", True),
    ("AFA-DLA (Ours) | 83.58 | 85.14", False),
    ("DLA | 85.14 | 83.58", False),
    ("AFA-DLA (Ours) | 85.14", False),
    ("AFA-DLA (Ours) | 85.14 | 83.58 invented", False),
])
def test_table_evidence_aligns_reported_scores_with_source_columns(quote, expected):
    spec = {
        "source": "| Method | mIoU (val) | mIoU (test) |\n"
                  "| --- | ---: | ---: |\n"
                  "| AFA-DLA (Ours) | 85.14 | 83.58 |",
        "rows": [{"method": "AFA-DLA (Ours)", "column": "mIoU (test)", "score": "83.58"},
                 {"method": "AFA-DLA (Ours)", "column": "mIoU (val)", "score": "85.14"}],
    }
    assert matches([{"text": quote}], "table_evidence_rows", spec) is expected


def test_pipeline_case_captures_state_without_reporting_credentials():
    def respond(request):
        if request.url.path.endswith("/login"):
            return httpx.Response(200, json={"data": {"accessToken": "private", "revision": 2}})
        assert request.headers["Authorization"] == "Bearer private"
        assert json.loads(request.content) == {"revision": 2}
        return httpx.Response(200, json={"rows": [{"doi": "10.1/known"}, {"doi": "10.1/other"}]})

    case = {
        "id": "fixture",
        "steps": [
            {"name": "login", "service": "backend", "method": "POST", "path": "/login",
             "capture": {"access_token": "data.accessToken", "revision": "data.revision"}},
            {"name": "retrieve", "service": "backend", "method": "POST", "path": "/search",
             "body": {"revision": "${revision}"},
             "checks": [{"path": "rows", "op": "length_lte", "value": 2}],
             "retrieval": {"path": "rows", "key": "doi", "gold": ["10.1/known"], "k": 1}},
        ],
    }
    with httpx.Client(base_url="http://fixture", transport=httpx.MockTransport(respond)) as client:
        result = run_case(case, {"backend": client})

    assert result["status"] == "PASS"
    assert "private" not in json.dumps(result)
    assert result["steps"][1]["retrieval"]["recall_at_k"] == 1


def test_pipeline_failed_step_blocks_dependent_requests():
    def respond(request):
        assert request.url.path == "/first"
        return httpx.Response(200, json={"item": None})

    case = {
        "id": "fixture",
        "steps": [
            {"name": "first", "service": "ai", "path": "/first",
             "checks": [{"path": "item", "op": "present"}]},
            {"name": "second", "service": "ai", "path": "/second"},
        ],
    }
    with httpx.Client(base_url="http://fixture", transport=httpx.MockTransport(respond)) as client:
        result = run_case(case, {"ai": client})
    assert result["status"] == "FAIL"
    assert [step["name"] for step in result["steps"]] == ["first"]


def test_agent_progress_preserves_completed_milestones_when_a_later_step_fails():
    case = {"id": "partial-progress", "steps": [
        {"name": "confirm", "service": "ai", "path": "/confirm",
         "checks": [{"path": "state", "op": "eq", "value": "CONFIRMED", "milestone": "confirmed"}]},
        {"name": "search", "service": "ai", "path": "/search",
         "checks": [{"path": "results", "op": "length_gte", "value": 1, "milestone": "retrieved"}]},
        {"name": "save", "service": "ai", "path": "/save",
         "checks": [{"path": "saved", "op": "eq", "value": True, "milestone": "persisted"}]},
    ]}

    def respond(request):
        assert request.url.path in ("/confirm", "/search")
        return httpx.Response(200, json={"state": "CONFIRMED", "results": []})

    with httpx.Client(base_url="http://fixture", transport=httpx.MockTransport(respond)) as client:
        result = run_case(case, {"ai": client})
    assert result["status"] == "FAIL"
    assert result["milestones"] == {"confirmed": "PASS", "retrieved": "FAIL", "persisted": "NOT_REACHED"}
    assert result["progress_rate"] == pytest.approx(1 / 3)


def test_profile_eval_requires_top_k_identity_not_just_http_success():
    dataset = yaml.safe_load((HERE / "data" / "m3-profile-search.yaml").read_text(encoding="utf-8"))
    case = dataset["cases"][0]
    data = [{"doi": "10.48550/arxiv.2003.00000"}]
    with httpx.Client(base_url="http://fixture", transport=httpx.MockTransport(
        lambda _: httpx.Response(200, json=data)
    )) as client:
        assert run_case(case, {"ai": client})["status"] == "FAIL"
        data.append({"doi": case["variables"]["gold"][0]})
        assert run_case(case, {"ai": client})["status"] == "PASS"


def test_m5_eval_sends_a_valid_snapshot_and_grades_against_the_same_excerpts():
    dataset = yaml.safe_load((HERE / "data" / "m5-gaps.yaml").read_text(encoding="utf-8"))
    for case in dataset["cases"]:
        def respond(request):
            snapshot = GenerateGapsRequest.model_validate_json(request.content)
            assert snapshot.papers[0].evidence[0].text == case["variables"]["first"]
            return httpx.Response(200, json={
                "gaps": [], "noGapReason": "Unresolved.", "model": "fixture",
                "workflowTrace": [
                    {"node": "generate_candidates", "status": "COMPLETED"},
                    {"node": "compare_candidates", "status": "COMPLETED"},
                ],
            })

        def judge(feature, payload):
            assert feature == "m5"
            assert payload["criteria"] == case["variables"]["criterion"]
            assert payload["papers"][1]["evidence"][0]["text"] == case["variables"]["second"]
            return {"verdict": "UNCLEAR", "reason": "Fixture"}

        with httpx.Client(base_url="http://fixture", transport=httpx.MockTransport(respond)) as client:
            result = run_case(case, {"ai": client}, evidence_judge=judge)
        assert result["steps"][0]["rule_status"] == "PASS"
        assert result["progress_rate"] == 1
        assert result["status"] == "FAIL"


def test_summary_judge_cannot_use_fields_ignored_by_the_writer():
    dataset = yaml.safe_load((HERE / "data" / "m4-summary-quality.yaml").read_text(encoding="utf-8"))
    case = next(case for case in dataset["cases"] if case["id"] == "M4-SQ-006")
    sources = case["steps"][0]["body"]["sources"]
    assert "Next, we leverage a relation matrix" in sources[1]["quote"]
    sources[1]["stray"] = "Evidence the writer will never see."

    def judge(_, writer_sources, rubric):
        assert "stray" not in writer_sources[1]
        assert "Next, we leverage a relation matrix" in writer_sources[1]["quote"]
        return {"passed": True}

    with httpx.Client(base_url="http://fixture", transport=httpx.MockTransport(
        lambda _: httpx.Response(200, json={"analysis": "Fixture"})
    )) as client:
        assert run_case(case, {"ai": client}, summary_judge=judge)["status"] == "PASS"


@pytest.mark.parametrize(("grade", "status"), [
    ({"passed": False, "critical_errors": [{"claim": "Wrong split"}]}, "PASS"),
    ({"passed": False, "critical_errors": []}, "FAIL"),
    ({"passed": True, "critical_errors": []}, "FAIL"),
])
def test_summary_control_requires_the_expected_kind_of_rejection(grade, status):
    dataset = yaml.safe_load((HERE / "data" / "m4-summary-quality.yaml").read_text(encoding="utf-8"))
    case = next(case for case in dataset["cases"] if case["id"] == "M4-SQ-C02")
    control = case["summary_control"]

    def judge(analysis, sources, rubric):
        assert (analysis, sources, rubric) == (control["analysis"], control["sources"], control["rubric"])
        return grade

    assert run_case(case, {}, summary_judge=judge)["status"] == status


@pytest.mark.parametrize(("expected_scope", "judge_verdict", "rule_status", "status"), [
    ("FULL_TEXT", "PASS", "PASS", "PASS"),
    ("ABSTRACT", "PASS", "FAIL", "FAIL"),
    ("FULL_TEXT", "UNCLEAR", "PASS", "FAIL"),
])
def test_m4_semantic_grade_does_not_override_source_checks(expected_scope, judge_verdict, rule_status, status):
    case = {"id": "fixture", "steps": [{
        "name": "Analyze", "service": "ai", "path": "/api/v1/papers/analyze", "body": {"title": "Paper"},
        "checks": [{"path": "scope", "op": "eq", "value": expected_scope}],
    }]}
    data = {"scope": "FULL_TEXT", "fields": {"methodology": {"value": "Uses LARS.",
            "evidence": [{"text": "We use LARS.", "location": "PDF p. 3"}]}}}

    def judge(feature, payload):
        assert feature == "m4"
        assert payload["fields"]["methodology"]["quotes"] == ["We use LARS."]
        return {"verdict": judge_verdict, "reason": "Fixture"}

    with httpx.Client(base_url="http://fixture", transport=httpx.MockTransport(
        lambda _: httpx.Response(200, json=data)
    )) as client:
        result = run_case(case, {"ai": client}, evidence_judge=judge, judge_analysis=True)
    assert result["status"] == status
    assert result["steps"][0]["rule_status"] == rule_status


def test_m6_judges_endpoint_evidence_without_source_arm_or_expected_verdict():
    dataset = yaml.safe_load((HERE / "data" / "m6-validate.yaml").read_text(encoding="utf-8"))
    case = dataset["cases"][0]
    data = {"verdict": "CONTRADICTED", "reasoningSummary": "The paper reports AdamW.", "iterations": 1,
            "queries": [{"query": "doi:10.48550/arxiv.2105.15203"}],
            "papers": [{"title": "SegFormer", "quote": "We use AdamW for Cityscapes.",
                        "sectionUrl": "https://ar5iv.labs.arxiv.org/html/2105.15203#S4.SS1"}]}

    def judge(feature, payload):
        assert feature == "m6"
        assert set(payload) == {"gap", "verdict", "reasoning", "limitations", "excerpts", "run_context"}
        assert payload["run_context"] == {
            "original_evidence": [],
            "search_queries": data["queries"],
            "search_rounds": 1,
        }
        assert payload["excerpts"] == [
            {"paper": "SegFormer", "doi": None, "quote": "We use AdamW for Cityscapes.", "scope": "full text"},
        ]
        return {"verdict": "PASS", "reason": "Fixture"}

    with httpx.Client(base_url="http://fixture", transport=httpx.MockTransport(
        lambda _: httpx.Response(200, json=data)
    )) as client:
        result = run_case(case, {"ai": client}, evidence_judge=judge)
    assert result["status"] == result["steps"][0]["rule_status"] == "PASS"
    assert result["steps"][0]["search_rounds"] == 1


def m4_case(case_id):
    dataset = yaml.safe_load((HERE / "data" / "m4-analysis.yaml").read_text(encoding="utf-8"))
    return next(case for case in dataset["cases"] if case["id"] == case_id)


@pytest.mark.parametrize(("sample", "expected"), [
    ("12 users were interviewed.", "PASS"),
    ("Twelve users were interviewed.", "PASS"),
    ("Interview study with twelve participants.", "PASS"),
    ("12", "PASS"),
    ("11 users were interviewed.", "FAIL"),
    ("Thirteen users were interviewed.", "FAIL"),
    ("112 users were interviewed.", "FAIL"),
    ("120 users were interviewed.", "FAIL"),
    ("12.5 users were interviewed.", "FAIL"),
    ("13 users were interviewed over 12 weeks.", "FAIL"),
])
def test_m4_abstract_fallback_checks_the_sample_count(sample, expected):
    response = {"scope": "ABSTRACT", "fields": {
        "dataset_or_sample": {"value": sample},
        "main_findings": {"value": "Participants had difficulty linking messages to the relevant line."},
    }}
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=response))
    with httpx.Client(base_url="http://fixture", transport=transport) as client:
        assert run_case(m4_case("M4-005"), {"ai": client})["status"] == expected


@pytest.mark.parametrize(("finding", "quote", "expected"), [
    ("Immediate hints: 14 tests; delayed hints: 10 tests.", "result", "PASS"),
    ("Participants passed 14 vs. 10 tests on average with immediate and delayed hints, respectively.", "result", "PASS"),
    ("The immediate-hint group passed an average of 14 tests, compared with 10 in the delayed-hint group.", "result", "PASS"),
    ("Immediate hints: 10 tests; delayed hints: 14 tests.", "result", "FAIL"),
    ("Compared with immediate hints, delayed hints passed 14 tests; compared with delayed hints, immediate hints passed 10 tests.", "result", "FAIL"),
    ("Immediate hints: 14 tests; delayed hints: 10 tests.", "method", "FAIL"),
    ("Immediate hints: 14 tests; delayed hints: 10 tests.", "fabricated", "FAIL"),
    ("Immediate hints: 14 tests; delayed hints: 10 tests.", "missing", "FAIL"),
])
def test_m4_gold_scores_group_assignments_and_supporting_evidence(finding, quote, expected):
    case = m4_case("M4-001")
    source = case["steps"][0]["body"]["abstractText"]
    method = next(sentence for sentence in source.split(". ") if "randomized" in sentence)
    result = next(sentence for sentence in source.split(". ") if "14 tests" in sentence)
    quotes = {"result": [method, result], "method": [method],
              "fabricated": [result + " despite extra tutoring"], "missing": []}
    response = {"scope": "ABSTRACT", "confidence": 0.8, "fields": {
        "methodology": {"value": "Randomized controlled trial"},
        "dataset_or_sample": {"value": "48 students"},
        "evaluation_metrics": {"items": ["Time to fix an error", "Tests passed"]},
        "main_findings": {"value": finding, "evidence": [{"text": text} for text in quotes[quote]]},
        "limitations": {"value": "One introductory course for one week"},
        "future_work": {"value": "Replicate across three institutions"},
    }}
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=response))
    with httpx.Client(base_url="http://fixture", transport=transport) as client:
        assert run_case(case, {"ai": client})["status"] == expected


@pytest.mark.parametrize(("overrides", "expected"), [
    ({}, "PASS"),
    ({"limitations": "Retention was measured beyond the final lab session."}, "FAIL"),
    ({"dataset_or_sample": "84 students across nine introductory database courses."}, "FAIL"),
    ({"main_findings": None}, "FAIL"),
])
def test_m4_long_case_scores_evidence_from_the_entire_paper(monkeypatch, overrides, expected):
    case = m4_case("M4-009")
    calls = []

    async def fake_tool(system, prompt, *, http_client=None):
        calls.append(prompt)
        sample = "We enrolled 84 students across four introductory database courses."
        finding = "The worked-example group fixed a median of 9 faulty joins versus 6 in the checklist group."
        limitation = "We did not measure retention beyond the final lab session."
        facts = {"dataset_or_sample": sample, "main_findings": finding, "limitations": limitation}
        assert all(fact in prompt for fact in facts.values())
        numbered = prompt.split("Full text:\n", 1)[1]
        blocks = [entry.split("] ", 1) for entry in numbered.split("\n\n")]
        fields = {}
        for field, fact in facts.items():
            block_id = next(block[1:] for block, text in blocks if fact in text)
            fields[field] = {"value": overrides.get(field, fact),
                             "evidence_spans": [{"start_block": block_id, "end_block": None, "text": fact}]}
        return {"fields": fields, "confidence": 0.8}

    monkeypatch.setattr(extraction, "_call_tool", fake_tool)
    app = FastAPI()
    app.include_router(analysis_router)
    with TestClient(app) as client:
        result = run_case(case, {"ai": client})

    assert result["status"] == expected, result
    assert len(calls) == 1


@pytest.mark.parametrize(("finding", "quote", "expected"), [
    ("AFA-DLA achieved 85.14 mIoU on validation and 83.58 mIoU on test.", "afa", "PASS"),
    ("AFA-DLA scored 83.58 on test and 85.14 on val.", "afa", "PASS"),
    ("AFA-DLA achieves 85.14 validation mIoU and 83.58 test mIoU.", "afa", "PASS"),
    ("AFA-DLA achieved 83.58 mIoU on validation and 85.14 mIoU on test.", "afa", "FAIL"),
    ("AFA-DLA achieved 85.14 on validation and 83.70 on test.", "afa", "FAIL"),
    ("AFA-DLA achieved 85.14 on validation and 83.58 on test.", "baseline", "FAIL"),
])
def test_m4_cityscapes_binds_scores_to_table_columns(finding, quote, expected):
    case = m4_case("M4-010")
    text = case["steps"][0]["body"]["fullText"]
    row = next(line for line in text.splitlines() if {"afa": "85.14", "baseline": "83.70"}[quote] in line)
    response = {"scope": "FULL_TEXT", "fields": {
        "main_findings": {"value": finding, "evidence": [{"text": row}]},
        "evaluation_metrics": {"items": ["mIoU"]},
    }}
    with httpx.Client(base_url="http://fixture", transport=httpx.MockTransport(
        lambda request: httpx.Response(200, json=response)
    )) as client:
        assert run_case(case, {"ai": client})["status"] == expected
