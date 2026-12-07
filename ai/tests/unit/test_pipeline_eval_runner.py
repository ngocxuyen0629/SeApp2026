import json

import httpx
import pytest
import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.analysis import extraction
from app.api.analysis import router as analysis_router
from app.core.config import settings
from evals.run_pipeline import HERE, matches, run_case


@pytest.mark.parametrize(("text", "expected"), [
    ("Atlas đạt 8,2% WER trên test [E1].\nBeacon đạt 7.10% WER trên test [E2].", True),
    ("Atlas đạt 8.2% WER trên test [E2].\nBeacon đạt 7.1% WER trên test [E1].", False),
    ("Atlas đạt 18.2% WER trên test [E1].\nBeacon đạt 7.1% WER trên test [E2].", False),
    ("Atlas đạt 8.2% WER trên validation [E1].\nBeacon đạt 7.1% WER trên test [E2].", False),
    ("Atlas đạt 8.2% WER trên test [E1].\nBeacon đạt 7.1% WER trên test.", False),
    ("Atlas đạt 8.2% WER trên test [E1] [E3].\nBeacon đạt 7.1% WER trên test [E2].", False),
])
def test_comparison_commentary_cites_the_matching_result(text, expected):
    rows = [
        {"model": "Atlas", "score": 8.2, "unit": "%", "split": "test", "metric": "WER"},
        {"model": "Beacon", "score": 7.1, "unit": "%", "split": "test", "metric": "WER"},
    ]
    assert matches(text, "comparison_commentary_evidence", rows) is expected


@pytest.mark.parametrize(("change", "expected"), [
    ({}, True),
    ({"protocol": "We only compare to published methods without using extra segmentation datasets."}, True),
    ({"protocol": "with extra segmentation datasets"}, False),
    ({"protocol": "without using extra segmentation datasets except Mapillary"}, False),
    ({"split": "validation"}, False),
    ({"rank": 2}, False),
])
def test_comparison_rows_accept_only_explicit_protocol_aliases(change, expected):
    row = {"protocol": "without using extra segmentation datasets", "split": "test", "rank": 1}
    check = {"rows": [row], "protocol_aliases": {
        "We only compare to published methods without using extra segmentation datasets.": row["protocol"],
    }}
    assert matches([{**row, **change}], "comparison_rows_eq", check) is expected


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
def test_m4_long_case_uses_map_reduce_and_scores_evidence_from_both_parts(monkeypatch, overrides, expected):
    case = m4_case("M4-009")
    monkeypatch.setattr(settings, "single_pass_chars", 60_000)
    monkeypatch.setattr(settings, "chunk_chars", 40_000)
    monkeypatch.setattr(settings, "max_chunks", 5)
    calls = []

    async def fake_tool(system, prompt):
        calls.append(prompt)
        sample = "We enrolled 84 students across four introductory database courses."
        finding = "The worked-example group fixed a median of 9 faulty joins versus 6 in the checklist group."
        limitation = "We did not measure retention beyond the final lab session."
        fields = {}
        if "Candidates per field:" in prompt:
            assert all(fact in prompt for fact in (sample, finding, limitation))
            fields = {k: {"value": value} for k, value in (
                ("dataset_or_sample", sample), ("main_findings", finding), ("limitations", limitation))}
            for field, value in overrides.items():
                fields[field]["value"] = value
        elif sample in prompt:
            assert finding not in prompt and limitation not in prompt
            fields = {"dataset_or_sample": {"value": sample, "evidence": [{"text": sample}]}}
        else:
            assert finding in prompt and limitation in prompt
            fields = {
                "main_findings": {"value": finding, "evidence": [{"text": finding}]},
                "limitations": {"value": limitation, "evidence": [{"text": limitation}]},
            }
        return {"fields": fields, "confidence": 0.8}

    monkeypatch.setattr(extraction, "_call_tool", fake_tool)
    app = FastAPI()
    app.include_router(analysis_router)
    with TestClient(app) as client:
        result = run_case(case, {"ai": client})

    assert result["status"] == expected, result
    assert len(calls) == 3
    assert "Candidates per field:" in calls[-1]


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
