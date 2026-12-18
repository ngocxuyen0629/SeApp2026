"""Bound serialized model input, retaining mandatory facts and exact source quotes."""

import json
from urllib.parse import urlsplit
import re
from collections import defaultdict
from importlib.resources import files
from itertools import chain
from typing import Literal

from .web_search import MAX_GROUNDING_SOURCES
from .models import LlmContext, Profile, QuestionTarget, Session
from .profile_guidance import open_questions
from .rules import evaluate_readiness, source_ids, unresolved_required_fields
from .search import keywords_current

M2_CHAT_MARKDOWN = (
    "Use Markdown for user-facing prose. Choose paragraphs, short headings, lists, or bold "
    "emphasis where helpful. A short reply can be a single paragraph. In longer replies, "
    "separate what is understood from the next question with a blank line. "
    "Use $...$ for inline formulas and put $$ on separate opening and closing lines for "
    "display formulas. Use formulas only when needed and keep them outside code blocks. "
    "Do not use HTML."
)
PROMPTS = {
    phase: files(f"{__package__}.prompts").joinpath(f"{phase}.txt").read_text(encoding="utf-8")
    .replace("{chat_markdown}", M2_CHAT_MARKDOWN)
    for phase in ("analyze", "compose")
}


WEB_ANALYZE_PROMPT = files(f"{__package__}.prompts").joinpath("web_analyze.txt").read_text(encoding="utf-8")
MAX_CONTEXT_CHARS = 24000


class ContextBudgetExceeded(ValueError):
    pass


def _compact_sources(profile, sources):
    data = profile.profile_data
    fields = list(data.fields.__dict__.values()) + [
        issue.proposed_value for issue in data.conflicts + data.scope_issues if issue.proposed_value
    ]
    quotes = defaultdict(list)
    for values in fields:
        for value in values if isinstance(values, list) else [values]:
            for key, quote in zip(value.source_message_ids, value.source_quotes, strict=True):
                if quote not in quotes[key]:
                    quotes[key].append(quote)
    return {
        key: {"id": str(key), "role": source.role, "kind": source.kind,
              "quotes": quotes[key] or ([source.text] if len(source.text) <= 480
                                       else [source.text[:320], source.text[-160:]])}
        for key, source in sources.items()
    }


def target_suffix(phase, target):
    if phase != "compose":
        return ""
    return "\nengine_target=" + (target.model_dump_json() if target else "null")


def explored_perspectives(messages, *, limit: int = 9, max_item_chars: int = 160) -> list[str]:
    """Keep the most recent unique prior perspective/option prompts bounded for compose."""
    seen: set[str] = set()
    ordered: list[str] = []
    for message in messages:
        if message.role != "ASSISTANT" or message.kind == "CANCEL" or not message.reply:
            continue
        for raw in message.reply.options:
            cleaned = " ".join(raw.split())[:max_item_chars].strip()
            key = cleaned.casefold()
            if cleaned and key not in seen:
                seen.add(key)
                ordered.append(cleaned)
    return ordered[-limit:]


def build_context(
    session: Session, *, phase: Literal["analyze", "compose"], candidate: Profile | None = None,
    target: QuestionTarget | None = None, history=(), source_catalog=None, restricted_terms=(),
    generate_keywords: bool | None = None, allow_reply: bool = False, grounding=(), ambiguity=None,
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
        "confirmed_fields": {
            name: confirmed if isinstance(value, list) else confirmed[0]
            for name, value in profile.profile_data.fields.__dict__.items()
            if (confirmed := [
                item.value for item in (value if isinstance(value, list) else [value])
                if item.status == "CONFIRMED" and not item.deferred and not item.not_applicable
                and not item.clarification_needed
            ])
        },
    }
    if phase == "compose":
        if ambiguity and target:
            mandatory["ambiguity"] = ambiguity
        mandatory["generate_keywords"] = (
            (not keywords_current(profile) and evaluate_readiness(profile).can_confirm)
            if generate_keywords is None
            else generate_keywords
        )
        if target is None and allow_reply:
            mandatory["allow_reply"] = True
        if grounding:
            mandatory["web_grounding"] = [
                {
                    "id": index,
                    "title": source.title,
                    "publisher_host": urlsplit(source.url).hostname,
                    "document_path": urlsplit(source.url).path[:200],
                    "snippet": source.snippet,
                }
                for index, source in enumerate(grounding[:MAX_GROUNDING_SOURCES], 1)
            ]
        if angles := explored_perspectives(chain(history, session.recent_messages[:-1])):
            mandatory["explored_perspectives"] = angles
    elif source_catalog is not None:
        mandatory["web_search_available"] = True
        if restricted_terms:
            mandatory["restricted_terms"] = list(restricted_terms)
        if source_catalog:
            mandatory["prior_web_sources"] = [
                {"id": source_id, "title": source.title, "excerpt": source.snippet[:180]}
                for source_id, source in source_catalog.items()
            ]

    # Keep the meaning of an ordinal reply even when the long suggestion turn drops out.
    if current and len(session.recent_messages) >= 2:
        previous = session.recent_messages[-2]
        choice = re.fullmatch(r"(?:hướng|phương án|lựa chọn|option)?\s*([1-3])(?:\s+đi)?[.!]?", current[0].text.strip(), re.I)
        if choice and previous.role == "ASSISTANT" and previous.reply and previous.reply.options:
            index = int(choice.group(1)) - 1
            if index < len(previous.reply.options):
                mandatory["referenced_option"] = {
                    "number": index + 1, "text": previous.reply.options[index],
                    "suggestion_message_id": str(previous.id),
                }

    memory = []
    wire_sources = {key: source.model_dump(mode="json", exclude={"steps"}) for key, source in sources.items()}

    def encode(messages):
        # Recent messages already carry their IDs and exact text. Send older sources once.
        ids = {message.id for message in messages}
        excerpts = [entry for _, entry, source in memory if source.id not in ids]
        memory_payload = {"history_excerpts": excerpts} if excerpts else {}
        return json.dumps(
            mandatory | memory_payload | {
                "messages": [message.model_dump(mode="json", exclude={"steps"}) for message in messages],
                "source_index": {
                    str(key): value for key, value in wire_sources.items()
                    if key not in ids
                },
            }, ensure_ascii=False, separators=(",", ":"),
        )

    selected = current[:]
    if phase == "analyze" and session.reply_language is None:
        language_instruction = (
            "Identify the language of the latest user message as a whole. "
            "Return reply_language='en' for English or 'vi' for Vietnamese. "
            "Names, quotes, and technical terms may be in a different language. "
            "If the language is unclear, return null. Write user-facing prose in the selected "
            "language, or Vietnamese when the selection is null."
        )
    else:
        language = "English" if session.reply_language == "en" else "Vietnamese"
        language_instruction = f"Write all user-facing prose in {language}."
        if phase == "analyze":
            language_instruction += " The session language is set. Return reply_language=null."
    title_instruction = ""
    if phase == "analyze":
        if session.suggested_title is None:
            title_instruction = (
                " Also return suggested_title: a concise 3-8 word title capturing the user's "
                "research topic in the same language as the user (no quotes, no prefix like "
                "'Topic:' or 'Đề tài:', no trailing period), or null if no clear topic is stated yet."
            )
        else:
            title_instruction = " The project title is already set. Return suggested_title=null."
    prompt = (
        f"{PROMPTS[phase]}\n{language_instruction}{title_instruction}"
        " Preserve exact source quotes, user-provided values, and schema keys."
    )
    if source_catalog is not None:
        prompt += "\n" + WEB_ANALYZE_PROMPT
    budget = MAX_CONTEXT_CHARS - len(prompt) - len(target_suffix(phase, target))
    payload = encode(selected)
    if len(payload) > budget:
        # Compress only the model payload; validators still receive the original messages.
        wire_sources = _compact_sources(profile, sources)
        payload = encode(selected)
        while len(payload) > budget and "web_grounding" in mandatory:
            # The evidence order covers distinct queries before adding alternatives.
            mandatory["web_grounding"].pop()
            if not mandatory["web_grounding"]:
                mandatory.pop("web_grounding")
            payload = encode(selected)
        while len(payload) > budget and "prior_web_sources" in mandatory:
            mandatory["prior_web_sources"].pop()
            if not mandatory["prior_web_sources"]:
                mandatory.pop("prior_web_sources")
            payload = encode(selected)
        if len(payload) > budget and "restricted_terms" in mandatory:
            # An incomplete privacy context cannot authorize retrieval.
            mandatory.pop("restricted_terms")
            mandatory["web_search_available"] = False
            prompt = prompt.removesuffix("\n" + WEB_ANALYZE_PROMPT)
            budget = MAX_CONTEXT_CHARS - len(prompt) - len(target_suffix(phase, target))
            payload = encode(selected)
        if len(payload) > budget and "explored_perspectives" in mandatory:
            mandatory.pop("explored_perspectives", None)
            payload = encode(selected)
        if len(payload) > budget:
            raise ContextBudgetExceeded("Mandatory clarification context exceeds the character budget")
    # Preserve a bounded extractive memory independently of the six-turn verbatim window.
    # Quotes are historical evidence. The current profile remains authoritative.
    if current:
        terms = set(re.findall(r"\w{3,}", current[0].text.casefold()))
        ranked = []
        for message in chain(history, session.recent_messages[:-1]):
            if message.id in sources or message.kind == "CANCEL":
                continue
            passages = re.split(r"(?<=[.!?])\s+|\n+", message.text.strip())
            def relevance(passage):
                return len(terms.intersection(re.findall(r"\w{3,}", passage.casefold())))
            if message.reply:
                passages.extend(message.reply.options)
            passage = max(passages, key=relevance)
            # Keep contiguous verbatim spans, including the end of a long decision.
            spans = [passage] if len(passage) <= 480 else [passage[:320], passage[-160:]]
            entry = {"message_id": str(message.id), "role": message.role, "quotes": spans}
            ranked.append((relevance(passage), message.role == "USER", message.sequence, entry, message))

        allowance = min(3600, (budget - len(payload)) // 3)
        for _, _, sequence, entry, message in sorted(ranked, key=lambda item: item[:3], reverse=True):
            memory.append((sequence, entry, message))
            if len(encode(selected)) - len(payload) > allowance:
                memory.pop()
        memory.sort(key=lambda item: item[0])
        payload = encode(selected)
    for message in reversed(session.recent_messages[:-1]):
        trial = [message] + selected
        trial_payload = encode(trial)
        if len(trial_payload) <= budget:
            selected, payload = trial, trial_payload
    # Spend remaining space on complete excerpts without evicting the conversation.
    for entry in mandatory.get("prior_web_sources", []):
        preview = entry["excerpt"]
        entry["excerpt"] = source_catalog[entry["id"]].snippet
        trial_payload = encode(selected)
        if len(trial_payload) <= budget:
            payload = trial_payload
        else:
            entry["excerpt"] = preview
    sources.update({message.id: message for message in selected})
    sources.update({message.id: message for _, _, message in memory})
    return LlmContext(
        messages=selected,
        source_index=sources,
        system_prompt=prompt,
        payload=payload,
        visible_sources={
            entry["id"]: grounding[entry["id"] - 1]
            for entry in mandatory.get("web_grounding", [])
        },
        phase=phase,
        profile=profile,
        pending_question=session.pending_question,
    )
