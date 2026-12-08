"""Pure rules. Snapshot IDs and versions belong to the final store transaction."""

import hashlib
import json
import re

from .intents import (
    AFFIRMATIONS, EXPLAIN_DECISION, is_regenerate_keywords, normalized_answer, session_decision_answer,
)
from .models import Analysis, FieldName, FieldValue, Issue, Message, Profile, Readiness
from .profile_guidance import clarification_reason, open_questions

REQUIRED_FIELDS = ("research_problem", "topic", "domain")
REQUIRED_GROUPS = tuple((name,) for name in REQUIRED_FIELDS) + (("target", "context"),)
KEYWORD_FIELDS = frozenset({
    "topic",
    "domain",
    "research_problem",
    "research_objective",
    "target",
    "context",
    "phenomenon_or_intervention",
    "expected_outcome",
})


def chat_budget_exhausted(session, text: str) -> bool:
    return (
        session.user_message_count >= 20
        and not is_regenerate_keywords(text)
        and not session_decision_answer(session, text)
        and not (
            session.pending_decision and normalized_answer(text) in AFFIRMATIONS | EXPLAIN_DECISION
        )
        and not unresolved_required_fields(session.current_profile)
        and not (
            session.pending_decision is None
            and evaluate_readiness(session.current_profile).can_confirm
            and normalized_answer(text) in AFFIRMATIONS
        )
    )


def confirm_profile(profile: Profile, reviewed_version: int | None) -> Profile:
    ready = evaluate_readiness(profile)
    if not ready.can_confirm:
        raise ValueError("The profile is not ready to be confirmed: " + "; ".join(ready.blocking_reasons))
    if profile.status == "CONFIRMED":
        return profile
    if reviewed_version != profile.version:
        raise ValueError("Review the current profile version first")
    candidate = profile.model_copy(update={"status": "CONFIRMED"}, deep=True)
    candidate.profile_data.readiness = evaluate_readiness(candidate)
    return candidate


def unresolved_required_fields(profile: Profile) -> tuple[str, ...]:
    return tuple(
        name
        for name in REQUIRED_FIELDS
        if (value := getattr(profile.profile_data.fields, name)).status != "CONFIRMED"
        or not (value.value or "").strip()
        or value.deferred
        or value.not_applicable
        or clarification_reason(name, value)
    )


def canonical_payload(profile: Profile) -> str:
    """Business payload used by the store to decide whether to allocate a snapshot."""
    payload = profile.model_dump(mode="json", exclude={"id", "version", "created_at", "updated_at"})
    payload["profile_data"].pop("keyword_version")
    return json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def issue_fingerprint(profile: Profile, fields: list[FieldName]) -> str:
    payload = {
        name: (
            [v.model_dump(mode="json") for v in value]
            if isinstance(value, list)
            else value.model_dump(mode="json")
        )
        for name in sorted(set(fields))
        for value in [getattr(profile.profile_data.fields, name)]
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()


def evaluate_readiness(profile: Profile) -> Readiness:
    fields = profile.profile_data.fields
    missing, unconfirmed = [], []
    for group in REQUIRED_GROUPS:
        values = [getattr(fields, name) for name in group]
        usable = [
            v for v in values if (v.value or "").strip() and not v.not_applicable and not v.deferred
        ]
        if not usable:
            missing.append("MISSING:" + "|".join(group))
        if not any(
            getattr(fields, name) in usable
            and getattr(fields, name).status == "CONFIRMED"
            and (
                name not in REQUIRED_FIELDS or not clarification_reason(name, getattr(fields, name))
            )
            for name in group
        ):
            unconfirmed.append("UNCONFIRMED:" + "|".join(group))
    issues = profile.profile_data.conflicts + profile.profile_data.scope_issues
    blockers = [f"{issue.kind}:{issue.id}" for issue in issues if issue.status == "OPEN"]
    review = not missing and not blockers
    confirm = review and not unconfirmed
    return Readiness(
        can_review=review,
        can_confirm=confirm,
        search_ready=confirm and profile.status == "CONFIRMED",
        blocking_reasons=missing + unconfirmed + blockers,
    )


def _validate_source(value: FieldValue, messages: dict) -> None:
    user_claim = (
        value.status in {"CONFIRMED", "TENTATIVE"} or value.deferred or value.not_applicable
    )
    if user_claim and (not value.source_message_ids or value.origin == "AI"):
        raise ValueError("User claims require user evidence")
    for source_id, quote in zip(value.source_message_ids, value.source_quotes, strict=True):
        message = messages.get(source_id)
        if message is None or quote not in message.text:
            raise ValueError("Source ID or quote does not exist")
        if message.kind == "CANCEL" or (user_claim and message.role != "USER"):
            raise ValueError("Assistant/cancel messages cannot establish user intent")


def _merge_issue(profile: Profile, incoming: Issue) -> None:
    collection = (
        profile.profile_data.conflicts
        if incoming.kind == "CONFLICT"
        else profile.profile_data.scope_issues
    )
    matches = [i for i in collection if set(i.affected_fields) == set(incoming.affected_fields)]
    fingerprint = issue_fingerprint(profile, incoming.affected_fields)
    # IDs and resolution are controlled by the engine, never by model output.
    existing = next(
        (i for i in matches if set(i.evidence_source_ids) == set(incoming.evidence_source_ids)),
        None,
    )
    if existing is None:
        existing = next(iter(matches), None)
    if existing is None:
        collection.append(
            Issue(
                kind=incoming.kind,
                affected_fields=incoming.affected_fields,
                description=incoming.description,
                fingerprint=fingerprint,
                evidence_source_ids=incoming.evidence_source_ids,
                proposed_value=incoming.proposed_value,
            )
        )
    elif existing.fingerprint != fingerprint or set(incoming.evidence_source_ids) - set(
        existing.evidence_source_ids
    ):
        reopened = existing.model_copy(
            update={
                "status": "OPEN",
                "fingerprint": fingerprint,
                "resolution_reason": None,
                "resolution_source_ids": [],
                "resolved_by": None,
                "proposed_value": incoming.proposed_value,
                "evidence_source_ids": list(
                    dict.fromkeys(existing.evidence_source_ids + incoming.evidence_source_ids)
                ),
            }
        )
        collection[collection.index(existing)] = reopened


def issue_values(profile: Profile, issue: Issue) -> list[FieldValue]:
    values = [getattr(profile.profile_data.fields, name) for name in issue.affected_fields]
    return [item for value in values for item in (value if isinstance(value, list) else [value])]


def resolve_chat_issue(
    profile: Profile, issue: Issue, message: Message, *, use_proposal: bool
) -> Profile | None:
    candidate = profile.model_copy(deep=True)
    if use_proposal:
        if issue.proposed_value is None or len(issue.affected_fields) != 1:
            return None
        field = issue.affected_fields[0]
        setattr(candidate.profile_data.fields, field, issue.proposed_value)
        invalidate_issues(candidate, {field})
        if candidate.profile_data.keyword_state == "CURRENT":
            candidate.profile_data.keyword_state = "STALE"
    values = issue_values(candidate, issue)
    if not values or any(
        v.status != "CONFIRMED" or not v.value or v.deferred or v.not_applicable for v in values
    ):
        return None
    collection = (
        candidate.profile_data.conflicts
        if issue.kind == "CONFLICT" else candidate.profile_data.scope_issues
    )
    index = next(i for i, current in enumerate(collection) if current.id == issue.id)
    collection[index] = collection[index].model_copy(update={
        "status": "RESOLVED",
        "resolution_reason": message.text,
        "resolution_source_ids": [message.id],
        "resolved_by": "USER",
        "fingerprint": issue_fingerprint(candidate, issue.affected_fields),
    })
    candidate.profile_data.unresolved_questions = open_questions(candidate)
    candidate.profile_data.readiness = evaluate_readiness(candidate)
    candidate.status = (
        "READY_FOR_REVIEW" if candidate.profile_data.readiness.can_review else "IN_PROGRESS"
    )
    return candidate


def invalidate_issues(profile: Profile, changed_fields: set) -> None:
    for collection in (profile.profile_data.conflicts, profile.profile_data.scope_issues):
        for index, issue in enumerate(collection):
            if changed_fields.intersection(issue.affected_fields):
                collection[index] = issue.model_copy(update={
                    "status": "OPEN",
                    "fingerprint": issue_fingerprint(profile, issue.affected_fields),
                    "resolution_reason": None,
                    "resolution_source_ids": [],
                    "resolved_by": None,
                    "proposed_value": None,
                })


def _restore_explicit_topic(profile: Profile, sources: dict) -> bool:
    fields = profile.profile_data.fields
    if any(v.value or v.deferred or v.not_applicable for v in (fields.topic, fields.domain)):
        return False
    intervention = fields.phenomenon_or_intervention
    if (
        intervention.status != "CONFIRMED"
        or intervention.origin != "USER"
        or intervention.deferred
        or intervention.not_applicable
    ):
        return False
    for source_id in intervention.source_message_ids:
        message = sources.get(source_id)
        if not message or message.role != "USER" or message.kind != "CHAT":
            continue
        match = re.fullmatch(
            r"(?:Tôi|Mình|Em|Chúng tôi)\s+(?:muốn|đang|sẽ)\s+nghiên cứu\s+"
            r"(?:về\s+)?([^.!?\n]+)[.!]?\s*",
            message.text.strip(),
            re.IGNORECASE,
        )
        if match and match[1] == intervention.value:
            fields.topic = FieldValue(
                value=intervention.value,
                status="CONFIRMED",
                origin="USER",
                source_message_ids=[source_id],
                source_quotes=[intervention.value],
            )
            return True
    return False


def apply_analysis(current: Profile, result: Analysis, messages: list[Message]) -> Profile:
    if result.acts and set(result.acts) <= {"ASK_EXPLANATION", "ASK_SUGGESTIONS"}:
        if result.patches or result.conflicts or result.scope_issues:
            raise ValueError(
                "Explanation-only or suggestion-only analysis cannot change the profile"
            )
        return current
    candidate = current.model_copy(deep=True)
    sources = {message.id: message for message in messages}
    changed_fields = set()
    proposals = {}
    disputed_fields = {
        name for issue in result.conflicts + result.scope_issues for name in issue.affected_fields
    }
    for patch in result.patches:
        previous = getattr(candidate.profile_data.fields, patch.field)
        if previous == patch.value:
            continue
        values = patch.value if isinstance(patch.value, list) else [patch.value]
        for value in values:
            _validate_source(value, sources)
            if value.not_applicable and not (
                patch.operation in {"REPLACE", "ACCEPT"}
                and {"ANSWER", "CORRECT"}.intersection(result.acts)
            ):
                raise ValueError("not_applicable requires explicit user acceptance")
        old_values = previous if isinstance(previous, list) else [previous]
        confirmed = any(value.status == "CONFIRMED" for value in old_values)
        explicit = patch.operation == "REPLACE" and "CORRECT" in result.acts
        accepted = patch.operation == "ACCEPT" and "ANSWER" in result.acts
        augmented = (
            patch.operation == "AUGMENT"
            and patch.field not in disputed_fields
            and isinstance(previous, FieldValue) and isinstance(patch.value, FieldValue)
            and bool(previous.value) and patch.value.status == "CONFIRMED"
            and (patch.value.value or "").startswith(previous.value)
            and {"ANSWER", "CORRECT"}.intersection(result.acts)
        )
        if patch.operation == "AUGMENT" and not augmented:
            continue
        if (
            [normalize_value(v) for v in old_values] == [normalize_value(v) for v in values]
            and all(v.status == "CONFIRMED" for v in old_values)
        ):
            continue
        if confirmed and not (explicit or accepted or augmented):
            # A guarded overwrite is not evidence of a contradiction.
            if values and all(v.status == "CONFIRMED" and v.value for v in values):
                proposals[patch.field] = patch.value
            continue
        if confirmed and any(value.status != "CONFIRMED" for value in values):
            continue
        if augmented:
            replacement = patch.value.model_copy(update={
                "source_message_ids": previous.source_message_ids + patch.value.source_message_ids,
                "source_quotes": previous.source_quotes + patch.value.source_quotes,
            })
        elif accepted:
            if isinstance(previous, list) or isinstance(patch.value, list):
                raise ValueError("Accept constraint proposals individually through explicit edits")
            if previous.value != patch.value.value:
                raise ValueError("ACCEPT must identify the existing proposal")
            # The proposal snapshot retains AI sources; a confirmed claim needs USER evidence.
            user_sources = [
                (source_id, quote)
                for source_id, quote in zip(
                    previous.source_message_ids, previous.source_quotes, strict=True
                )
                if source_id in sources
                and sources[source_id].role == "USER"
                and sources[source_id].kind != "CANCEL"
            ]
            replacement = patch.value.model_copy(
                update={
                    "origin": "MIXED" if previous.origin in {"AI", "MIXED"} else "USER",
                    "source_message_ids": [source_id for source_id, _ in user_sources]
                    + patch.value.source_message_ids,
                    "source_quotes": [quote for _, quote in user_sources]
                    + patch.value.source_quotes,
                }
            )
        else:
            replacement = patch.value
        setattr(
            candidate.profile_data.fields,
            patch.field,
            replacement.model_copy(deep=True)
            if isinstance(replacement, FieldValue)
            else [v.model_copy(deep=True) for v in replacement],
        )
        changed_fields.add(patch.field)

    if (
        {"ANSWER", "CORRECT"}.intersection(result.acts)
        and not any(patch.field in {"topic", "domain"} for patch in result.patches)
        and _restore_explicit_topic(candidate, sources)
    ):
        changed_fields.add("topic")

    invalidate_issues(candidate, changed_fields)
    for issue in result.conflicts + result.scope_issues:
        if issue.kind == "CONFLICT" and issue not in result.conflicts:
            raise ValueError("Issue kind and collection disagree")
        if issue.kind == "SCOPE" and issue not in result.scope_issues:
            raise ValueError("Issue kind and collection disagree")
        if not issue.evidence_source_ids:
            continue
        for source_id in issue.evidence_source_ids:
            if source_id not in sources or sources[source_id].role != "USER":
                raise ValueError("Issue evidence must refer to user messages")
        proposed = proposals.get(issue.affected_fields[0]) if len(issue.affected_fields) == 1 else None
        _merge_issue(candidate, issue.model_copy(update={"proposed_value": proposed}))

    if candidate.profile_data == current.profile_data:
        return current
    candidate.profile_data.unresolved_questions = open_questions(candidate)
    if (changed_fields & KEYWORD_FIELDS) and candidate.profile_data.keyword_state == "CURRENT":
        candidate.profile_data.keyword_state = "STALE"
    if current.status == "CONFIRMED":
        candidate.status = "NEEDS_REVIEW"
    candidate.profile_data.readiness = evaluate_readiness(candidate)
    if candidate.status not in {"NEEDS_REVIEW", "CONFIRMED"}:
        candidate.status = (
            "READY_FOR_REVIEW" if candidate.profile_data.readiness.can_review else "IN_PROGRESS"
        )
    if len(candidate.model_dump_json().encode("utf-8")) > 65536:
        raise ValueError("Profile exceeds 64 KiB UTF-8")
    return candidate


def source_ids(profile):
    """All source messages needed to interpret fields and issue resolutions."""
    ids = set()
    for value in profile.profile_data.fields.__dict__.values():
        for field in value if isinstance(value, list) else [value]:
            ids.update(field.source_message_ids)
    for issue in profile.profile_data.conflicts + profile.profile_data.scope_issues:
        ids.update(issue.evidence_source_ids + issue.resolution_source_ids)
        proposal = issue.proposed_value
        for field in proposal if isinstance(proposal, list) else ([proposal] if proposal else []):
            ids.update(field.source_message_ids)
    return ids


def normalize_value(field: FieldValue) -> tuple:
    return (
        " ".join((field.value or "").casefold().split()).rstrip("."),
        field.deferred, field.not_applicable, field.clarification_needed,
    )
