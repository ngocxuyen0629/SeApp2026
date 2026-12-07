from uuid import uuid4

import pytest

from app.clarification import rules
from app.clarification.intents import (
    decision_answer, is_regenerate_keywords, session_decision_answer,
)
from app.clarification.models import PendingDecision, QuestionTarget, Session


def _question():
    return QuestionTarget(field="target", reason="MISSING", context_revision="1")


def _decision():
    return PendingDecision(profile_version=1, assistant_message_id=uuid4())


@pytest.mark.parametrize("text", ["Confirm", "confirm.", "  CONFIRM! "])
def test_bare_english_confirm_answers_open_question_as_normal_reply(text):
    session = Session(pending_question=_question())
    assert decision_answer(text) == ("xác nhận", None)
    assert session_decision_answer(session, text) is None


@pytest.mark.parametrize("text", ["Confirm", "confirm!"])
def test_bare_english_confirm_is_decision_without_question_or_with_pending_decision(text):
    assert session_decision_answer(Session(), text) == ("xác nhận", None)
    pending = Session(pending_question=_question(), pending_decision=_decision())
    assert session_decision_answer(pending, text) == ("xác nhận", None)


@pytest.mark.parametrize("text", ["Xác nhận", "xác nhận."])
def test_vietnamese_confirm_stays_unconditional(text):
    assert session_decision_answer(Session(pending_question=_question()), text) == ("xác nhận", None)
    assert session_decision_answer(Session(), text) == ("xác nhận", None)


@pytest.mark.parametrize(("text", "expected"), [
    ("Confirm version 3", ("xác nhận", 3)),
    ("keep scope version 2", ("giữ phạm vi", 2)),
    ("Use proposal version 4.", ("chọn đề xuất", 4)),
    ("Chọn đề xuất bản 5", ("chọn đề xuất", 5)),
])
def test_versioned_decisions_stay_unconditional(text, expected):
    assert session_decision_answer(Session(pending_question=_question()), text) == expected


def test_bare_confirm_answering_question_still_counts_against_chat_budget(monkeypatch):
    monkeypatch.setattr(rules, "unresolved_required_fields", lambda profile: ())
    session = Session(pending_question=_question(), user_message_count=20)
    assert rules.chat_budget_exhausted(session, "Confirm")
    assert not rules.chat_budget_exhausted(session, "Xác nhận")
    assert not rules.chat_budget_exhausted(session, "Regenerate search keywords")


@pytest.mark.parametrize("text", [
    "Tạo lại từ khóa tìm kiếm", "tạo lại từ khóa tìm kiếm ",
    "Regenerate search keywords", "  REGENERATE SEARCH KEYWORDS",
])
def test_regenerate_keywords_accepts_vietnamese_and_english(text):
    assert is_regenerate_keywords(text)


@pytest.mark.parametrize("text", ["Regenerate search keywords please", "regenerate keywords", "Tạo lại từ khóa"])
def test_regenerate_keywords_requires_exact_phrase(text):
    assert not is_regenerate_keywords(text)
