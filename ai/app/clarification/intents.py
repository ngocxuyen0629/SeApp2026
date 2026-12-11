"""Recognize explicit session decisions, affirmations, and exact utility commands."""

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
