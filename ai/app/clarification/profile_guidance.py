"""Shared clarification priorities and open questions for the literature handoff."""

from .models import Profile

EXPLORATION_FIELDS = (
    "target",
    "context",
    "expected_outcome",
    "outcome_measure",
    "research_objective",
    "comparison",
)

QUESTIONS = {
    "research_problem": "Điều gì còn chưa rõ hoặc khó khăn cụ thể nào cần tìm hiểu?",
    "research_objective": "Nghiên cứu cần mô tả, giải thích, so sánh hay đánh giá điều gì?",
    "phenomenon_or_intervention": "Hiện tượng hoặc cách hỗ trợ/can thiệp cần quan sát là gì?",
    "target": "Nhóm đối tượng nào và đặc điểm nào của họ liên quan đến vấn đề?",
    "context": "Vấn đề xuất hiện trong hoạt động, nhiệm vụ hoặc điều kiện nào?",
    "topic": "Chủ đề cụ thể bạn quan tâm là gì?",
    "domain": "Bạn muốn tập trung vào lĩnh vực nào?",
    "expected_outcome": "Khía cạnh cụ thể nào cần quan sát để trả lời vấn đề đã nêu?",
    "outcome_measure": "Dấu hiệu hoặc tiêu chí nào cho biết kết quả cần đánh giá?",
    "comparison": "Cần đối chiếu với nhóm hoặc điều kiện nào, hay không cần so sánh?",
    "constraints": "Ràng buộc nào ảnh hưởng trực tiếp đến phạm vi nghiên cứu?",
}

# Open questions are shown in the (English-only) profile panel, independent of the chat language.
ENGLISH_OPEN_QUESTIONS = {
    "research_problem": "What remains unclear, or which specific difficulty needs to be investigated?",
    "research_objective": "Should the study describe, explain, compare or evaluate something?",
    "phenomenon_or_intervention": "Which phenomenon or form of support/intervention should be observed?",
    "target": "Which target group, and which of their characteristics relate to the problem?",
    "context": "In which activity, task or conditions does the problem arise?",
    "topic": "What specific topic are you interested in?",
    "domain": "Which field would you like to focus on?",
    "expected_outcome": "Which specific aspect should be observed to answer the stated problem?",
    "outcome_measure": "Which signs or criteria indicate the outcome to be assessed?",
    "comparison": "Which group or condition should it be compared with, or is no comparison needed?",
    "constraints": "Which constraints directly affect the scope of the study?",
}
def is_descriptive_study(profile: Profile) -> bool:
    design = profile.profile_data.study_design
    return design is not None and design.kind == "DESCRIPTIVE"


def open_questions(profile: Profile) -> list[str]:
    """Refresh field-derived questions while retaining pre-existing free-text notes."""
    prefixes = tuple(f"[{name}]" for name in QUESTIONS)
    skip_empty = {"comparison", "outcome_measure"} if is_descriptive_study(profile) else set()
    questions = []
    for name, question in ENGLISH_OPEN_QUESTIONS.items():
        value = getattr(profile.profile_data.fields, name)
        if isinstance(value, list) or value.not_applicable:
            continue
        if value.deferred:
            questions.append(f"[{name}] Deferred: {question}")
        elif value.clarification_needed:
            questions.append(f"[{name}] {value.clarification_needed}")
        elif value.status != "CONFIRMED":
            if name in skip_empty and not value.value:
                continue
            detail = f" Clarify the choice “{value.value}”." if value.value else ""
            questions.append(f"[{name}] {question}{detail}")
    questions.extend(
        q for q in profile.profile_data.unresolved_questions if not q.startswith(prefixes)
    )
    return list(dict.fromkeys(questions))[:100]
