import pytest

from app.clarification.models import Analysis, FieldValue, Message, Patch, Profile
from app.clarification.profile_guidance import open_questions
from app.clarification.rendering import render_problem_profile
from app.clarification.rules import apply_analysis


def patch(message, field, *, reason=None):
    return Patch(field=field, operation="REPLACE", value=FieldValue(
        value=message.text, status="CONFIRMED", source_message_ids=[message.id],
        source_quotes=[message.text], clarification_needed=reason,
    ))


def listed_fields(profile):
    return {question.split("]", 1)[0][1:] for question in open_questions(profile)}


def test_topic_only_changes_when_analysis_patches_topic():
    message = Message(sequence=1, role="USER", text="Tôi muốn nghiên cứu về trợ lý tìm nguồn")
    intervention = patch(message, "phenomenon_or_intervention")
    intervention.value.value = "trợ lý tìm nguồn"
    result = Analysis(acts=["ANSWER"], patches=[intervention])
    profile = apply_analysis(Profile(), result, [message])
    assert profile.profile_data.fields.topic.status == "MISSING"

    differently_worded = Message(sequence=2, role="USER", text="Cái tôi muốn tìm hiểu là cách trợ lý tìm nguồn")
    topic = patch(differently_worded, "topic")
    result = Analysis(acts=["ANSWER"], patches=[topic])
    assert apply_analysis(profile, result, [message, differently_worded]).profile_data.fields.topic.status == "CONFIRMED"


def test_keyword_in_an_experimental_objective_does_not_mark_it_descriptive():
    message = Message(sequence=1, role="USER", text="Compare two survey interfaces on completion time")
    analysis = Analysis(acts=["ANSWER"], patches=[patch(message, "research_objective")])
    assert {"comparison", "outcome_measure"} <= listed_fields(apply_analysis(Profile(), analysis, [message]))


def test_model_assessment_uses_user_evidence_and_clears_on_scope_change():
    message = Message(sequence=1, role="USER", text="Map the types of evidence used to recommend papers")
    analysis = Analysis.model_validate({
        "acts": ["ANSWER"],
        "patches": [patch(message, "research_objective")],
        "study_design": {
            "kind": "DESCRIPTIVE",
            "evidence": {"message_id": message.id, "quote": message.text},
        },
    })
    profile = apply_analysis(Profile(), analysis, [message])
    assert not {"comparison", "outcome_measure"} & listed_fields(profile)
    assert "**Measure**" not in render_problem_profile(profile, language="en")

    new_objective = Message(sequence=2, role="USER", text="Compare the two interfaces on time to complete a task")
    change = Analysis(acts=["CORRECT"], patches=[patch(new_objective, "research_objective")])
    changed = apply_analysis(profile, change, [message, new_objective])
    assert {"comparison", "outcome_measure"} <= listed_fields(changed)

    invalid = analysis.study_design.evidence.model_copy(update={"quote": "No such phrase"})
    analysis.study_design.evidence = invalid
    with pytest.raises(ValueError, match="Study design requires"):
        apply_analysis(Profile(), analysis, [message])


def test_measure_ambiguity_uses_model_reason_instead_of_exact_phrases():
    message = Message(sequence=1, role="USER", text="hiệu quả")
    clear = Analysis(acts=["ANSWER"], patches=[patch(message, "outcome_measure")])
    assert "outcome_measure" not in listed_fields(apply_analysis(Profile(), clear, [message]))

    vague = Message(sequence=2, role="USER", text="Trải nghiệm có ích hơn")
    reason = "Clarify what observable behavior would show a benefit."
    analysis = Analysis(acts=["ANSWER"], patches=[patch(vague, "outcome_measure", reason=reason)])
    assert f"[outcome_measure] {reason}" in open_questions(apply_analysis(Profile(), analysis, [vague]))
