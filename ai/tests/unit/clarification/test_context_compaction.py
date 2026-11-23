import json

from app.clarification import context
from app.clarification.models import Message, QuestionTarget, Reply, Session


def test_compose_reserves_target_before_selecting_history(monkeypatch):
    older = Message(sequence=1, role="ASSISTANT", text="x" * 5000,
                    reply=Reply(kind="SUGGESTIONS", options=["one", "two", "three"]))
    user = Message(sequence=2, role="USER", text="hướng 3 đi")
    session = Session(recent_messages=[older, user])
    target = QuestionTarget(field="domain", reason="MISSING", context_revision="1")
    full = context.build_context(session, phase="compose", target=target)
    monkeypatch.setattr(context, "MAX_CONTEXT_CHARS", len(full.payload) + len(full.system_prompt))
    compact = context.build_context(session, phase="compose", target=target)
    data = json.loads(compact.payload)
    assert compact.messages == [user]
    assert compact.source_index[user.id] == user
    assert len(compact.payload + compact.system_prompt + context.target_suffix("compose", target)) <= context.MAX_CONTEXT_CHARS
    assert session.recent_messages == [older, user]
