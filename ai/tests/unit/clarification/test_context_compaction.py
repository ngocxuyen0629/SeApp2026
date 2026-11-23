import json

from app.clarification import context
from app.clarification.models import Message, QuestionTarget, Reply, Session


def test_both_clarification_prompts_allow_flexible_markdown():
    for phase in ("analyze", "compose"):
        prompt = context.build_context(Session(), phase=phase).system_prompt
        assert "tiêu đề nhỏ" in prompt and "danh sách" in prompt
        assert "không in đậm cả câu" not in prompt


def test_compaction_preserves_selected_option_and_reserves_target(monkeypatch):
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
    assert data["referenced_option"]["text"] == "three"
    assert len(compact.payload + compact.system_prompt + context.target_suffix("compose", target)) <= context.MAX_CONTEXT_CHARS
    assert session.recent_messages == [older, user]

def test_old_decision_recalled_for_free_text_in_both_phases():
    old = Message(sequence=1, role="USER", text="Dùng Cohen kappa để đo đồng thuận.")
    recent = [Message(sequence=n, role="ASSISTANT", text="Trao đổi về nhóm đối tượng.") for n in range(2, 7)]
    recent.append(Message(sequence=7, role="USER", text="Giữ cách tính kappa lúc đầu."))
    session = Session(recent_messages=recent)
    for phase in ("analyze", "compose"):
        result = context.build_context(session, phase=phase, history=[old])
        excerpt = json.loads(result.payload)["history_excerpts"][0]
        assert excerpt["quotes"] == [old.text]
        assert result.source_index[old.id] == old
        assert len(result.messages) == 6
