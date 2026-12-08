"""Recognize explicit synthesis requests even when extraction misses the intent."""

import re

REGENERATE_KEYWORDS = "tạo lại từ khóa tìm kiếm"
# Accepted spellings of the keyword-regeneration request (compared case-insensitively, exact match).
REGENERATE_KEYWORDS_ALIASES = frozenset({REGENERATE_KEYWORDS, "regenerate search keywords"})

AFFIRMATIONS = {"đúng", "đúng vậy", "đúng rồi", "đồng ý", "xác nhận", "yes", "ok"}
EXPLAIN_DECISION = {"là sao", "ý là sao", "giải thích", "what do you mean"}


def normalized_answer(text: str) -> str:
    return " ".join(text.casefold().split()).rstrip(".!?").strip()


# English replies offered by English-session prompts map to the canonical (Vietnamese) actions.
_ENGLISH_DECISIONS = {"confirm": "xác nhận", "keep scope": "giữ phạm vi", "use proposal": "chọn đề xuất"}


def is_regenerate_keywords(text: str) -> bool:
    return text.strip().casefold() in REGENERATE_KEYWORDS_ALIASES


def _decision_text(text: str) -> str:
    return " ".join(text.casefold().split()).rstrip(".!").strip()


def decision_answer(text: str) -> tuple[str, int | None] | None:
    text = _decision_text(text)
    if text in {"xác nhận", "confirm"}:
        return ("xác nhận", None)
    match = re.fullmatch(
        r"(xác nhận|giữ phạm vi|chọn đề xuất) bản ([1-9][0-9]{0,17})"
        r"|(confirm|keep scope|use proposal) version ([1-9][0-9]{0,17})",
        text,
    )
    if not match:
        return None
    if match[1]:
        return (match[1], int(match[2]))
    return (_ENGLISH_DECISIONS[match[3]], int(match[4]))


def session_decision_answer(session, text: str) -> tuple[str, int | None] | None:
    """Like decision_answer, but a bare English "confirm" only counts as the profile decision
    when a decision is pending or no clarifying question is open (mirrors the AFFIRMATIONS guard),
    so "Confirm" answering a question such as "Please confirm the target group" stays a normal reply."""
    answer = decision_answer(text)
    if (
        answer == ("xác nhận", None) and _decision_text(text) == "confirm"
        and session.pending_decision is None and session.pending_question
    ):
        return None
    return answer


def requested_suggestion_count(text: str, acts=()) -> int | None:
    text = " ".join(text.casefold().split())
    if re.search(
        r"(?:không cần|đừng|không muốn)\s+(?:đưa ra\s+|gợi ý\s+|mở\s+)?(?:thêm\s+)?(?:gợi ý|đề xuất|góc nhìn)"
        r"|\b(?:no more|don't|do not)\s+(?:need\s+|want\s+|suggest\s+|give\s+|show\s+)?(?:me\s+)?(?:more\s+|other\s+|different\s+)?(?:suggestions|options|perspectives|angles)\b",
        text,
    ):
        return None
    if re.search(
        r"(?:tôi|mình|em)\s+chọn\s+(?:gợi ý|hướng|đề xuất)"
        r"|(?:gợi ý|hướng|đề xuất)\s+\d+\s+(?:phù hợp|hay|tốt)",
        text,
    ) and not re.search(r"đưa ra|(?:gợi ý|đề xuất)\s+(?:thêm|tiếp|giúp)", text):
        return None
    request = re.search(
        r"(?:đưa ra|cho|giúp|hãy|cần|muốn|xin|đổi|mở(?:\s+thêm)?)\s+(?:tôi\s+|mình\s+)?"
        r"(?:(?:\d+|một|hai|ba)\s+)?(?:gợi ý|đề xuất|hướng|góc nhìn)"
        r"|(?:gợi ý|đề xuất|góc nhìn)\s+(?:(?:\d+|một|hai|ba)\s+|giúp|cho|thêm|tiếp|khác)"
        r"|\b(?:suggest|show|give|offer|explore|try)\s+(?:me\s+)?(?:(?:\d+|one|two|three)\s+)?(?:more\s+|other\s+|different\s+|fresh\s+)?(?:suggestions|options|perspectives|angles)\b",
        text,
    )
    if not request and "ASK_SUGGESTIONS" not in acts:
        return None
    count = re.search(
        r"(?:gợi ý|đề xuất|góc nhìn)\s+(\d+|một|hai|ba)\b"
        r"|\b(\d+|một|hai|ba|one|two|three)\s+(?:other\s+|different\s+|more\s+|fresh\s+)?(?:gợi ý|đề xuất|hướng|phương án|lựa chọn|cách đo|góc nhìn|suggestions|options|perspectives|angles)\b",
        text,
    )
    if not count:
        return 3
    token = next(group for group in count.groups() if group)
    words = {"một": 1, "hai": 2, "ba": 3, "one": 1, "two": 2, "three": 3}
    return max(1, min(3, words.get(token, int(token) if token.isdigit() else 3)))


def wants_question_help(text: str) -> bool:
    return text.strip().casefold().rstrip(".!?") in {"chưa biết", "chưa rõ", "không biết"}
