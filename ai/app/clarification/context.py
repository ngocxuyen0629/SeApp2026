"""Bound serialized model input, retaining mandatory facts and exact source quotes."""

import json
from importlib.resources import files
from typing import Literal

from .intents import requested_suggestion_count
from .models import Analysis, Composition, LlmContext, Profile, QuestionTarget, Session
from .profile_guidance import clarification_reason, open_questions
from .rules import evaluate_readiness, source_ids, unresolved_required_fields
from .search import keywords_current

SCHEMAS = {"analyze": Analysis.model_json_schema(), "compose": Composition.model_json_schema()}
PROMPTS = {
    phase: files(f"{__package__}.prompts").joinpath(f"{phase}.txt").read_text(encoding="utf-8")
    for phase in SCHEMAS
}


MAX_CONTEXT_CHARS = 24000


def target_suffix(phase, target):
    if phase == "analyze":
        return ""
    return "\nengine_target=" + (target.model_dump_json() if target else "null")


def build_context(
    session: Session, *, phase: Literal["analyze", "compose"], candidate: Profile | None = None, target: QuestionTarget | None = None
) -> LlmContext:
    profile = candidate or session.current_profile
    current = session.recent_messages[-1:]
    available = {m.id: m for m in session.source_messages + session.recent_messages}
    required_ids = source_ids(profile)
    if required_ids - available.keys():
        raise ValueError("Missing required profile source messages")
    sources = {key: available[key] for key in required_ids}
    sources.update({m.id: m for m in current})
    profile_payload = profile.model_dump(mode="json")
    profile_payload["profile_data"]["unresolved_questions"] = open_questions(profile)
    mandatory = {
        "original_idea": session.original_idea,
        "required_fields_pending": unresolved_required_fields(profile),
        "profile": profile_payload,
        "pending_question": session.pending_question.model_dump(mode="json")
        if session.pending_question
        else None,
        "schema": SCHEMAS[phase],
        "confirmed_fields": {
            name: value.value
            for name, value in profile.profile_data.fields.__dict__.items()
            if not isinstance(value, list)
            and value.status == "CONFIRMED"
            and not value.deferred
            and not value.not_applicable
            and not clarification_reason(name, value)
        },
    }
    if phase == "compose":
        mandatory["generate_keywords"] = (
            not keywords_current(profile)
            and evaluate_readiness(profile).can_confirm
        )
        analysis = session.pending_turn.analysis if session.pending_turn else None
        count = requested_suggestion_count(
            current[-1].text if current else "", analysis.acts if analysis else ()
        )
        if count:
            mandatory.update(
                response_mode="SUGGESTIONS", suggestion_count=count, generate_keywords=False
            )

    def encode(messages):
        return json.dumps(
            mandatory
            | {
                "messages": [m.model_dump(mode="json") for m in messages],
                "source_index": {
                    str(key): value.model_dump(mode="json") for key, value in sources.items()
                },
            },
            ensure_ascii=False,
            separators=(",", ":"),
        )

    selected = current[:]
    prompt = PROMPTS[phase]
    budget = MAX_CONTEXT_CHARS - len(target_suffix(phase, target))
    if len(encode(selected)) + len(prompt) > budget:
        raise ValueError("Mandatory context exceeds 24000 characters; use local edits/export")
    for message in reversed(session.recent_messages[:-1]):
        trial = [message] + selected
        if len(trial) <= 6 and len(encode(trial)) + len(prompt) <= budget:
            selected = trial
    # Optional history may be cited only when it was actually sent.
    sources.update({m.id: m for m in selected})
    payload = encode(selected)
    while len(payload) + len(prompt) > budget and len(selected) > 1:
        removed = selected.pop(0)
        if removed.id not in required_ids:
            sources.pop(removed.id, None)
        payload = encode(selected)
    if len(payload) + len(prompt) > budget:
        raise ValueError("Mandatory context exceeds 24000 characters")
    return LlmContext(
        messages=selected,
        source_index=sources,
        system_prompt=prompt,
        payload=payload,
        phase=phase,
        profile=profile,
        pending_question=session.pending_question,
    )
