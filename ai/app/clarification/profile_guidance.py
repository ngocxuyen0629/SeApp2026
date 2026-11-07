"""Shared clarification priorities and open questions for the literature handoff."""

from .models import FieldValue, Profile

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


def clarification_reason(name: str, value: FieldValue) -> str | None:
    """A confirmed preference may still be too broad to operationalize."""
    if value.clarification_needed:
        return value.clarification_needed
    text = (value.value or "").strip().casefold().rstrip(".!?")
    if name == "outcome_measure" and text in {
        "độ chính xác hoặc chất lượng kết quả",
        "thời gian, số lần thử hoặc mức độ hoàn thành",
        "giải thích, quan sát hoặc phỏng vấn để hiểu cách thực hiện",
    }:
        return "Đã chọn hướng quan sát; cần làm rõ sẽ ghi nhận điều gì trong nhiệm vụ cụ thể."
    if name in {"expected_outcome", "outcome_measure"} and text in {
        "hiệu quả",
        "hiệu quả thực hiện",
        "hiệu suất",
        "performance",
        "effectiveness",
    }:
        return "Cần nêu kết quả cụ thể và dấu hiệu hoặc tiêu chí để quan sát kết quả đó."
    return None


def open_questions(profile: Profile) -> list[str]:
    """Refresh field-derived questions while retaining pre-existing free-text notes."""
    prefixes = tuple(f"[{name}]" for name in QUESTIONS)
    questions = []
    for name, question in QUESTIONS.items():
        value = getattr(profile.profile_data.fields, name)
        if isinstance(value, list) or value.not_applicable:
            continue
        if value.deferred:
            questions.append(f"[{name}] Đã để sau: {question}")
        elif reason := clarification_reason(name, value):
            questions.append(f"[{name}] {reason}")
        elif value.status != "CONFIRMED":
            detail = f" Cần làm rõ lựa chọn “{value.value}”." if value.value else ""
            questions.append(f"[{name}] {question}{detail}")
    questions.extend(
        q for q in profile.profile_data.unresolved_questions if not q.startswith(prefixes)
    )
    return list(dict.fromkeys(questions))[:100]
