from uuid import uuid4

from app.clarification.context import build_context
from app.clarification.models import Analysis, Message, Session
from app.clarification.store import SqliteSessionStore


def test_analysis_normalizes_suggested_title():
    analysis = Analysis(suggested_title='  "AI Tutoring for Python."  ')
    assert analysis.suggested_title == "AI Tutoring for Python"

    blank = Analysis(suggested_title='   "" . ')
    assert blank.suggested_title is None

    long_title = Analysis(suggested_title="A" * 150)
    assert long_title.suggested_title == "A" * 120


def test_context_requests_suggested_title_until_set():
    session = Session(original_idea="AI tutoring for Python")
    session.recent_messages = [Message(sequence=1, role="USER", text="AI tutoring for Python")]

    ctx_initial = build_context(session, phase="analyze")
    assert "Also return suggested_title" in ctx_initial.system_prompt

    session_with_title = session.model_copy(update={"suggested_title": "AI Tutoring for Python"})
    ctx_after = build_context(session_with_title, phase="analyze")
    assert "Return suggested_title=null." in ctx_after.system_prompt


def test_store_persists_first_suggested_title_without_overwriting(tmp_path):
    store = SqliteSessionStore(tmp_path)
    try:
        session = store.create("AI tutoring for Python")
        turn_id = uuid4()
        session = store.accept_turn(session, turn_id, "AI tutoring for Python", expected_revision=session.revision)
        first = store.save_candidate(
            session,
            session.current_profile,
            Analysis(reply_language="en", suggested_title="AI Tutoring for Python"),
            expected_revision=session.revision,
        )
        assert first.suggested_title == "AI Tutoring for Python"

        second = store.save_candidate(
            first,
            first.current_profile,
            Analysis(reply_language="en", suggested_title="Different Title"),
            expected_revision=first.revision,
        )
        assert second.suggested_title == "AI Tutoring for Python"
    finally:
        store.close()
