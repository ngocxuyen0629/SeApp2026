"""Recognize explicit synthesis requests even when extraction misses the intent."""

import re

REGENERATE_KEYWORDS = "tạo lại từ khóa tìm kiếm"

AFFIRMATIONS = {"đúng", "đúng vậy", "đúng rồi", "đồng ý", "xác nhận", "yes", "ok"}
EXPLAIN_DECISION = {"là sao", "ý là sao", "giải thích", "what do you mean"}


def normalized_answer(text: str) -> str:
    return " ".join(text.casefold().split()).rstrip(".!?").strip()


def decision_answer(text: str) -> tuple[str, int | None] | None:
    text = " ".join(text.casefold().split()).rstrip(".!").strip()
    if text == "xác nhận":
        return (text, None)
    match = re.fullmatch(
        r"(xác nhận|giữ phạm vi|chọn đề xuất) bản ([1-9][0-9]{0,17})",
        text,
    )
    return (match[1], int(match[2])) if match else None


def requested_suggestion_count(text: str, acts=()) -> int | None:
    text = " ".join(text.casefold().split())
    if re.search(r"(?:không cần|đừng|không muốn)\s+(?:đưa ra\s+)?(?:gợi ý|đề xuất)", text):
        return None
    if re.search(
        r"(?:tôi|mình|em)\s+chọn\s+(?:gợi ý|hướng|đề xuất)"
        r"|(?:gợi ý|hướng|đề xuất)\s+\d+\s+(?:phù hợp|hay|tốt)",
        text,
    ) and not re.search(r"đưa ra|(?:gợi ý|đề xuất)\s+(?:thêm|tiếp|giúp)", text):
        return None
    request = re.search(
        r"(?:đưa ra|cho|giúp|hãy|cần|muốn|xin)\s+(?:tôi\s+|mình\s+)?"
        r"(?:(?:\d+|một|hai|ba)\s+)?(?:gợi ý|đề xuất|hướng)"
        r"|(?:gợi ý|đề xuất)\s+(?:(?:\d+|một|hai|ba)\s+|giúp|cho|thêm|tiếp)",
        text,
    )
    if not request and "ASK_SUGGESTIONS" not in acts:
        return None
    count = re.search(
        r"(?:gợi ý|đề xuất)\s+(\d+|một|hai|ba)\b"
        r"|\b(\d+|một|hai|ba)\s+(?:gợi ý|đề xuất|hướng|phương án|lựa chọn|cách đo)\b",
        text,
    )
    if not count:
        return 3
    token = next(group for group in count.groups() if group)
    return max(
        1, min(3, {"một": 1, "hai": 2, "ba": 3}.get(token, int(token) if token.isdigit() else 3))
    )


def wants_question_help(text: str) -> bool:
    return text.strip().casefold().rstrip(".!?") in {"chưa biết", "chưa rõ", "không biết"}
