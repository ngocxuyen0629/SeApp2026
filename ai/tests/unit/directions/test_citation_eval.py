import asyncio
from types import SimpleNamespace

import pytest
import yaml

from app.directions.schemas import CitationAnchor
from evals.run_m6_citations import DATASET, evaluate, grade


@pytest.mark.parametrize(("index", "reasoning", "limitation", "anchors", "failed"), [
    (
        0, "Delayed retention scores improved by eight percentage points.", [],
        [{"text": "Delayed retention scores improved by eight percentage points.", "evidence_ids": ["P1", "P2"]}],
        "correct_source",
    ),
    (
        0, "P2 found that delayed retention scores improved by eight percentage points.", [],
        [{"text": "P2 found that delayed retention scores improved by eight percentage points.", "evidence_ids": ["P2"]}],
        "no_internal_labels_in_prose",
    ),
    (
        1, "All sessions were desktop only. Improving scores on phones remains a hypothesis.", [],
        [
            {"text": "All sessions were desktop only.", "evidence_ids": ["E1"]},
            {"text": "Improving scores on phones remains a hypothesis.", "evidence_ids": ["E1"]},
        ],
        "uncertainty_left_uncited",
    ),
    (
        2, "Participants practised for three weeks. The abstract does not settle the reminder frequency.",
        ["The study does not report the reminder frequency."],
        [{"text": "Participants practised for three weeks.", "evidence_ids": ["P1"]}],
        "no_unsupported_omission",
    ),
])
def test_citation_grader_rejects_each_targeted_error(index, reasoning, limitation, anchors, failed):
    case = yaml.safe_load(DATASET.read_text(encoding="utf-8"))["cases"][index]
    checks = grade(case, reasoning, limitation, anchors)
    assert [check for check, passed in checks.items() if not passed] == [failed]


@pytest.mark.parametrize("uncertainty", [
    "It does not establish whether the full study reports weekly reminder counts.",
    "Whether the study reports the number of reminders sent each week remains undetermined.",
    "The abstract's silence cannot establish that the full study omits reminder counts.",
])
def test_citation_grader_accepts_uncertainty_about_the_full_study_without_citing_it(uncertainty):
    case = yaml.safe_load(DATASET.read_text(encoding="utf-8"))["cases"][2]
    finding = "Participants practised for three weeks."
    reasoning = f"{finding} {uncertainty}"
    checks = grade(case, reasoning, [], [{"text": finding, "evidence_ids": ["P1"]}])
    assert all(checks.values())


def test_citation_grader_accepts_a_separate_two_source_contrast():
    case = yaml.safe_load(DATASET.read_text(encoding="utf-8"))["cases"][0]
    finding = "Delayed retention scores improved by eight percentage points."
    contrast = "An eight-point immediate quiz improvement is not a delayed retention result."
    checks = grade(case, f"{finding} {contrast}", [], [
        {"text": finding, "evidence_ids": ["P2"]},
        {"text": contrast, "evidence_ids": ["P1", "P2"]},
    ])
    assert all(checks.values())


def test_citation_judge_receives_limitations_and_linked_quotes_and_can_fail_a_case():
    case = yaml.safe_load(DATASET.read_text(encoding="utf-8"))["cases"][1]
    limitation = "No phones were tested."

    async def assess(_state):
        return {
            "reasoning": "Improving scores on phones remains a hypothesis.",
            "synthesis": {
                "known_limitations": [limitation],
                "citation_anchors": [CitationAnchor(text=limitation, evidence_ids=["E1"])],
            },
        }

    def judge(feature, payload):
        assert feature == "m6_citations"
        assert payload["limitations"] == [limitation]
        assert payload["citation_anchors"] == [{"text": limitation, "evidence_ids": ["E1"]}]
        assert payload["excerpts"]["E1"]["quote"] == case["project_excerpt"]["excerpt"]
        assert payload["excerpts"]["P1"]["quote"] == case["papers"][0]["excerpt"]
        assert payload["excerpts"]["P1"]["scope"] == "abstract"
        assert "expected_ids" not in payload
        return {"verdict": "FAIL", "reason": "Synthetic judge failure"}

    result = asyncio.run(evaluate(case, SimpleNamespace(_assess=assess), judge))
    assert all(result["checks"].values())
    assert result["evidence_judge"]["verdict"] == "FAIL"
    assert not result["passed"]
