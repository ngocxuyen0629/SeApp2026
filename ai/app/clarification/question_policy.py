"""Select one target, using relevant content rather than session revision to deduplicate."""

import hashlib

from .models import FieldValue, Profile, QuestionTarget, Session
from .profile_guidance import EXPLORATION_FIELDS, clarification_reason
from .rules import (
    REQUIRED_GROUPS,
    evaluate_readiness,
    issue_fingerprint,
    unresolved_required_fields,
)


def _question_context(value: FieldValue) -> str:
    return hashlib.sha256(
        value.model_dump_json(exclude={"source_message_ids", "source_quotes"}).encode()
    ).hexdigest()


def normalize_question_history(session: Session, candidate: Profile | None = None) -> Session:
    """Convert recognized legacy contexts before the next metadata commit."""
    aliases = {}
    for profile in [session.current_profile] + ([candidate] if candidate else []):
        for group in (
            *REQUIRED_GROUPS,
            ("expected_outcome",),
            ("topic", "domain"),
            ("research_problem", "phenomenon_or_intervention"),
        ):
            legacy = issue_fingerprint(profile, list(group))
            for name in group:
                aliases[name, legacy] = _question_context(
                    getattr(profile.profile_data.fields, name)
                )
    updated = session.model_copy(deep=True)
    for question in updated.asked_questions + (
        [updated.pending_question] if updated.pending_question else []
    ):
        if question.reason in {"MISSING", "UNCERTAIN"}:
            question.context_revision = aliases.get(
                (question.field, question.context_revision), question.context_revision
            )
    return updated


def choose_question(
    session: Session, candidate: Profile, *, priority_field=None, ambiguity=None
) -> QuestionTarget | None:
    required = unresolved_required_fields(candidate)
    needs_scope = any(
        reason.endswith(":target|context")
        for reason in evaluate_readiness(candidate).blocking_reasons
    )
    targets = []
    legacy_contexts = {}
    for issue in candidate.profile_data.conflicts + candidate.profile_data.scope_issues:
        if issue.status == "OPEN":
            context = (
                issue_fingerprint(candidate, issue.affected_fields)
                + str(issue.id)
                + ",".join(sorted(str(source) for source in issue.evidence_source_ids))
            )
            field, reason = issue.affected_fields[0], issue.kind
            fingerprint = hashlib.sha256(context.encode()).hexdigest()
            pending = session.pending_question
            if pending and (pending.field, pending.reason, pending.context_revision) == (field, reason, fingerprint):
                return pending
            return QuestionTarget(field=field, reason=reason, context_revision=fingerprint)
    fields = candidate.profile_data.fields
    if priority_field and ambiguity:
        value = getattr(fields, priority_field)
        if isinstance(value, list) or not (value.deferred or value.not_applicable):
            context = hashlib.sha256(ambiguity.strip().casefold().encode()).hexdigest()
            pending = session.pending_question
            if pending and (pending.field, pending.reason) == (priority_field, "REFINE"):
                return pending
            return QuestionTarget(field=priority_field, reason="REFINE", context_revision=context)
    intervention = fields.phenomenon_or_intervention
    for name in required:
        value = getattr(fields, name)
        reason = (
            "REFINE"
            if clarification_reason(name, value)
            else "UNCERTAIN"
            if (value.value or "").strip() and not value.deferred and not value.not_applicable
            else "EXPLORE"
            if name == "research_problem" and intervention.value
            else "MISSING"
        )
        targets.append((name, reason, _question_context(value)))
    # Ask for enough scope to search. Keep other details open in the review.
    for name in EXPLORATION_FIELDS[:2] if needs_scope else ():
        value = getattr(fields, name)
        refine = clarification_reason(name, value)
        if value.deferred or value.not_applicable or (value.status == "CONFIRMED" and not refine):
            continue
        context = _question_context(value)
        legacy_contexts[name] = {issue_fingerprint(candidate, [name])}
        reason = "REFINE" if refine else "EXPLORE" if value.value is None else "UNCERTAIN"
        targets.append((name, reason, context))
    history = session.asked_questions + (
        [session.pending_question] if session.pending_question else []
    )
    for field, reason, context in targets:
        pending = session.pending_question
        if (
            field not in required
            and reason in {"EXPLORE", "UNCERTAIN", "REFINE"}
            and pending
            and pending.field == field
            and pending.reason == reason
            and _question_context(getattr(session.current_profile.profile_data.fields, field))
            == context
        ):
            return pending
        if field in required and reason in {"MISSING", "UNCERTAIN", "EXPLORE", "REFINE"}:
            pending = session.pending_question
            if (
                pending
                and pending.field == field
                and pending.reason in {"MISSING", "UNCERTAIN", "EXPLORE", "REFINE"}
                and _question_context(getattr(session.current_profile.profile_data.fields, field))
                == _question_context(getattr(fields, field))
            ):
                return pending.model_copy(update={"reason": reason, "context_revision": context})
            return QuestionTarget(field=field, reason=reason, context_revision=context)
        if not any(
            q.field == field
            and (q.reason == reason or (reason == "MISSING" and q.reason == "EXPLORE"))
            and (
                reason == "MISSING"
                or q.context_revision == context
                or (
                    reason == "UNCERTAIN"
                    and q.context_revision in legacy_contexts.get(field, set())
                )
            )
            for q in history
        ):
            return QuestionTarget(field=field, reason=reason, context_revision=context)
    return None
