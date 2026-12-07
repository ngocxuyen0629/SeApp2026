import pytest

from evals.summary_judge import grade_summary

SOURCES = [{"label": "E1", "quote": "A gets 84.0% mIoU on validation."}]
RUBRIC = [
    {"id": "split", "claim": "Keep the validation split.", "evidence": ["E1"]},
    {"id": "metric", "claim": "Name the metric.", "evidence": ["E1"], "required": False},
]


def judge_output(*, met=True, errors=None):
    return {
        "criteria": [
            {"id": "split", "met": met, "reason": "Validation scope assessed.", "citations": ["E1"]},
            {"id": "metric", "met": False, "reason": "Optional detail omitted.", "citations": []},
        ],
        "critical_errors": errors or [],
    }


@pytest.mark.parametrize("summary", [
    "A reports 84.0% on validation [E1].",
    "## Results\n\n- A reports 84.0% on validation [E1].",
    "| Split | Score |\n| --- | --- |\n| Validation | 84.0% [E1] |",
])
def test_judge_accepts_different_layouts_without_requiring_optional_findings(summary):
    result = grade_summary(summary, SOURCES, RUBRIC, lambda _: judge_output())
    assert result["passed"]
    assert result["missing_required"] == []


def test_critical_error_fails_even_if_required_criteria_pass():
    error = {"claim": "84.0% on test", "reason": "The quote says validation, not test.", "evidence": ["E1"]}
    result = grade_summary("A also reports 84.0% on test [E1].", SOURCES, RUBRIC,
                           lambda _: judge_output(errors=[error]))
    assert not result["passed"]
    assert result["critical_errors"] == [error]


def test_missing_required_fails_and_incomplete_judge_output_is_an_error():
    summary = "A used a dataset [E1]."
    result = grade_summary(summary, SOURCES, RUBRIC, lambda _: judge_output(met=False))
    assert not result["passed"]
    assert result["missing_required"] == ["split"]
    with pytest.raises(ValueError, match="every criterion"):
        grade_summary(summary, SOURCES, RUBRIC, lambda _: {"criteria": [], "critical_errors": []})
