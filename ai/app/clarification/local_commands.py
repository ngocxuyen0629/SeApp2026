"""Local commands never call a model; provenance and snapshots share one transaction."""

import json
import re

from .models import Analysis, FieldValue, Message, Patch, TurnResult
from .question_policy import choose_question, normalize_question_history
from .rendering import local_reply, question_text, render_export, render_review
from .rules import REQUIRED_FIELDS, apply_analysis, confirm_profile, evaluate_readiness, issue_fingerprint


def apply_command(service, session, command, *, profile_version=None, refreshed_keywords=None):
    session = normalize_question_history(session)
    store = service.store
    language = session.reply_language
    english = language == "en"
    existing = store.get_turn(command.command_id)
    if existing:
        updated = store.apply_local_command(
            session, command, session.current_profile, expected_revision=session.revision
        )
        return TurnResult(session=updated, display_text=render_review(updated.current_profile, language=language))
    profile = session.current_profile
    candidate = profile.model_copy(deep=True)
    message = None
    reviewed = False
    target = None
    text = ""
    name = command.name
    if name == "cancel":
        return service.cancel(session, command.command_id)
    if name == "retry":
        raise ValueError("Use asynchronous retry")
    if session.pending_turn and name not in {"profile", "review", "export"}:
        raise ValueError("Use /retry or /cancel before editing")
    if name in {"profile", "review"}:
        for issue in profile.profile_data.conflicts + profile.profile_data.scope_issues:
            service.displayed_issues[issue.id] = issue_fingerprint(profile, issue.affected_fields)
        if session.pending_turn:
            return TurnResult(session=session, display_text=render_review(profile, language=language))
        reviewed = name == "review"
        text = render_review(profile, language=language)
        if name == "profile":
            return TurnResult(session=session, display_text=text)
    elif name in {"set", "skip"}:
        field = command.arguments.get("field")
        if name == "skip":
            if not session.pending_question:
                raise ValueError("There is no question to skip")
            field = session.pending_question.field
            if field in REQUIRED_FIELDS:
                return TurnResult(
                    session=session,
                    display_text=(
                        (
                            f"{field} is a required field and cannot be skipped before confirming the profile. "
                            "You can reply 'I'm not sure, suggest some options' to get more choices, "
                            "or /exit to pause.\n"
                            if english else
                            f"{field} là trường bắt buộc, chưa thể bỏ qua để chốt hồ sơ. "
                            "Bạn có thể trả lời 'chưa biết, gợi ý giúp tôi' để nhận thêm lựa chọn, "
                            "hoặc /exit để tạm dừng.\n"
                        )
                        + question_text(session.pending_question, profile, language=language)
                    ),
                )
        if field not in type(profile.profile_data.fields).model_fields:
            raise ValueError("Invalid field name")
        message = Message(
            sequence=store.next_sequence(), role="USER", kind="LOCAL_EDIT", text=command.raw_text
        )
        raw = command.arguments.get("value", "")
        if name == "skip":
            if field == "constraints":
                raise ValueError("Use /set constraints [] to edit constraints")
            previous = getattr(profile.profile_data.fields, field)
            user_ids = {
                m.id for m in session.source_messages if m.role == "USER" and m.kind != "CANCEL"
            }
            sources = [
                (sid, quote)
                for sid, quote in zip(
                    previous.source_message_ids, previous.source_quotes, strict=True
                )
                if sid in user_ids
            ]
            value = previous.model_copy(
                update={
                    "deferred": True,
                    "origin": "MIXED"
                    if getattr(profile.profile_data.fields, field).origin in {"AI", "MIXED"}
                    else "USER",
                    "source_message_ids": [sid for sid, _ in sources] + [message.id],
                    "source_quotes": [quote for _, quote in sources] + [command.raw_text],
                }
            )
        elif field == "constraints":
            decoded = json.loads(raw)
            if not isinstance(decoded, list) or any(
                not isinstance(v, str) or not v.strip() for v in decoded
            ):
                raise ValueError("constraints must be a JSON array of non-empty strings")
            tokens = re.findall(r'"(?:[^"\\]|\\.)*"', raw)
            value = [
                FieldValue(
                    value=item,
                    status="CONFIRMED",
                    origin="USER",
                    source_message_ids=[message.id],
                    source_quotes=[token],
                )
                for item, token in zip(decoded, tokens, strict=True)
            ]
        else:
            if not raw.strip():
                raise ValueError("The value must not be empty")
            value = FieldValue(
                value=raw,
                status="CONFIRMED",
                origin="USER",
                source_message_ids=[message.id],
                source_quotes=[raw],
            )
        result = Analysis(
            acts=["CORRECT"], patches=[Patch(field=field, value=value, operation="REPLACE")]
        )
        candidate = apply_analysis(profile, result, session.source_messages + [message])
        if name == "skip":
            target = choose_question(session, candidate)
        text = (
            question_text(target, candidate, language=language)
            if name == "skip"
            else "Edit saved. Use /review before /confirm."
            if english else "Đã lưu chỉnh sửa. Dùng /review trước /confirm."
        )
    elif name == "resolve":
        issue_id = command.arguments["issue_id"]
        reason = command.arguments["reason"].strip()
        issue = next(
            (
                i
                for i in candidate.profile_data.conflicts + candidate.profile_data.scope_issues
                if str(i.id) == issue_id
            ),
            None,
        )
        if issue is None or not reason:
            raise ValueError("The issue does not exist or the reason is missing")
        fingerprint = issue_fingerprint(profile, issue.affected_fields)
        if service.displayed_issues.get(issue.id) != fingerprint:
            raise ValueError("Use /profile or /review to view the current issue before resolving")
        if issue.status == "RESOLVED":
            return TurnResult(
                session=session,
                display_text="The issue has already been resolved." if english else "Issue đã được xử lý.",
            )
        for field in issue.affected_fields:
            values = getattr(candidate.profile_data.fields, field)
            values = values if isinstance(values, list) else [values]
            if not values or any(v.status != "CONFIRMED" or not v.value for v in values):
                raise ValueError("All related fields must be CONFIRMED; use /set first")
        message = Message(
            sequence=store.next_sequence(),
            role="USER",
            kind="LOCAL_RESOLUTION",
            text=command.raw_text,
        )
        # Set resolution metadata together before assignment validation.
        resolved = issue.model_copy(
            update={
                "status": "RESOLVED",
                "resolution_reason": reason,
                "resolution_source_ids": [message.id],
                "resolved_by": "USER",
                "fingerprint": fingerprint,
            }
        )
        collection = (
            candidate.profile_data.conflicts
            if issue.kind == "CONFLICT"
            else candidate.profile_data.scope_issues
        )
        collection[collection.index(issue)] = resolved
        if candidate.status == "CONFIRMED":
            candidate.status = "NEEDS_REVIEW"
        candidate.profile_data.readiness = evaluate_readiness(candidate)
        target = session.pending_question
        if target and target.reason in {"CONFLICT", "SCOPE"}:
            target = choose_question(session, candidate)
        text = (
            "Your decision was saved; use /review and then /confirm." if english
            else "Đã lưu quyết định của bạn; dùng /review rồi /confirm."
        )
    elif name == "confirm":
        store.validate_profile(profile)
        candidate = confirm_profile(
            profile, profile_version if profile_version is not None else session.last_reviewed_version
        )
        if refreshed_keywords and refreshed_keywords.limited().core_terms:
            candidate.profile_data.search_keywords = refreshed_keywords.limited()
            candidate.profile_data.keyword_state = "CURRENT"
            candidate.profile_data.keyword_version = candidate.version
        text = "Profile confirmed." if english else "Đã xác nhận hồ sơ."
    elif name == "export":
        path = store.export_profile(session.id, json.loads(render_export(profile)))
        return TurnResult(session=session, display_text=f"Exported {path}" if english else f"Đã xuất {path}")
    else:
        raise ValueError("Unsupported command")
    updated = store.apply_local_command(
        session,
        command,
        candidate,
        expected_revision=session.revision,
        message=message,
        reviewed=reviewed,
        next_question=target,
        reply_text=text if name == "skip" else None,
        reply_data=local_reply(target, candidate, language=language) if name == "skip" else None,
    )
    if name == "confirm":
        try:
            path = store.export_profile(
                updated.id, json.loads(render_export(updated.current_profile))
            )
            text += f"\nExported {path}" if english else f"\nĐã xuất {path}"
        except OSError:
            text += (
                "\nThe profile was saved but the export failed; use /export or /confirm to try again."
                if english else "\nHồ sơ đã lưu nhưng export lỗi; dùng /export hoặc /confirm để thử lại."
            )
    return TurnResult(
        session=updated,
        display_text=text,
        reply=local_reply(target, candidate) if name == "skip" else None,
    )
