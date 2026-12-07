import json

from app.clarification import context
from app.clarification.models import FieldValue, Message, QuestionTarget, Reply, Session


def test_clarification_prompts_allow_markdown_and_latex():
    for phase in ("analyze", "compose", "refine"):
        prompt = context.PROMPTS[phase]
        assert "short headings, lists, or bold" in prompt
        assert "$...$ for inline formulas" in prompt
        assert "$$ on separate opening and closing lines" in prompt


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


def test_compacts_mandatory_old_messages_but_keeps_exact_quotes_and_originals():
    quote = "Compare visual grounding in classroom diagrams."
    old = Message(sequence=1, role="USER", text="A" * 5000 + quote + "B" * 2800)
    other = Message(sequence=2, role="USER", text="C" * 5000 + "Vietnamese labels" + "D" * 2800)
    constraint = Message(sequence=3, role="USER", text="E" * 5000 + "Use public data" + "F" * 2800)
    latest = Message(sequence=4, role="USER", text="Keep the study scope above. " + "x" * 3000)
    session = Session(source_messages=[old, other, constraint], recent_messages=[latest])
    fields = session.current_profile.profile_data.fields
    fields.topic = FieldValue(value="Visual grounding", status="CONFIRMED",
                              source_message_ids=[old.id], source_quotes=[quote])
    fields.context = FieldValue(value="Vietnamese labels", status="CONFIRMED",
                                source_message_ids=[other.id], source_quotes=["Vietnamese labels"])
    fields.constraints = [FieldValue(value="Use public data", status="CONFIRMED",
                                     source_message_ids=[constraint.id], source_quotes=["Use public data"])]

    for phase in ("analyze", "compose"):
        result = context.build_context(session, phase=phase)
        sources = json.loads(result.payload)["source_index"]
        assert sources[str(old.id)]["quotes"] == [quote]
        assert sources[str(other.id)]["quotes"] == ["Vietnamese labels"]
        assert sources[str(constraint.id)]["quotes"] == ["Use public data"]
        assert result.source_index[old.id] == old
        assert result.messages == [latest]
        assert len(result.payload + result.system_prompt + context.target_suffix(phase, None)) <= context.MAX_CONTEXT_CHARS
