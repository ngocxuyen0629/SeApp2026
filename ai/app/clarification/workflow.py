"""A finite LangGraph; SQLite is the sole durable owner of recovery state."""

import time
from typing import TypedDict

from langgraph.graph import END, START, StateGraph
from pydantic import ValidationError

from .context import build_context
from .intents import (
    AFFIRMATIONS, EXPLAIN_DECISION, REGENERATE_KEYWORDS, decision_answer, normalized_answer,
    requested_suggestion_count, wants_question_help,
)
from .llm import LlmOutputError, PermanentLlmError, call_with_retry, validate_composition
from .models import Analysis, Attempt, Composition, FieldValue, Patch, Reply, Session
from .profile_guidance import EXPLORATION_FIELDS
from .question_policy import choose_question, normalize_question_history
from .rendering import (
    local_reply,
    limit_main_reply,
    question_text,
    render_issue,
    render_review,
    render_research_suggestions,
    render_suggestions,
)
from .rules import (
    REQUIRED_FIELDS, apply_analysis, confirm_profile, evaluate_readiness, issue_fingerprint,
    resolve_chat_issue,
)
from .search import keywords_current

class GraphState(TypedDict, total=False):
    session: Session
    prepared: dict
    result: object


class TurnEngine:
    def __init__(self, llm, store, settings, on_event=None):
        self.llm, self.store, self.settings = llm, store, settings
        self.session = None
        self.on_event = on_event
        self.timings = {"context_s": 0.0, "model_s": 0.0, "validation_s": 0.0}

    def status(self, text):
        if self.on_event:
            self.on_event({"type": "status", "text": text})

    def context(self, *, phase, candidate=None, target=None):
        started = time.perf_counter()
        try:
            recent = self.session.recent_messages
            history = self.store.history_before(recent[0].sequence) if recent else ()
            return build_context(self.session, phase=phase, candidate=candidate, target=target,
                                 history=history)
        finally:
            self.timings["context_s"] += time.perf_counter() - started

    async def _call(self, phase, operation):
        turn = self.store.get_turn(self.session.pending_turn.client_turn_id)
        episode = turn["episode"]
        used = [
            a
            for a in self.session.pending_turn.attempts
            if a.episode == episode and a.logical_call == phase
        ]
        last = None
        attempt_started = None
        error_type = None
        error_code = None
        elapsed_ms = None

        def outcome(status):
            usage = getattr(self.llm, "last_usage", {})
            error_info = getattr(self.llm, "last_error_info", {}) if status == "ERROR" else {}
            return last.model_copy(
                update={
                    "outcome": status,
                    "input_tokens": usage.get("input_tokens"),
                    "output_tokens": usage.get("output_tokens"),
                    "error_type": error_type if status == "ERROR" else None,
                    "error_code": error_code if status == "ERROR" else None,
                    "provider_error_type": error_info.get("provider_error_type"),
                    "http_status": error_info.get("http_status"),
                    "elapsed_ms": elapsed_ms
                    if elapsed_ms is not None
                    else (time.perf_counter() - attempt_started) * 1000,
                }
            )

        def record():
            nonlocal last, attempt_started, error_type, error_code, elapsed_ms
            if self.on_event:
                self.on_event({"type": "reset"})
            previous = outcome("ERROR") if last else None
            last = Attempt(episode=episode, logical_call=phase, attempt=len(used) + 1)
            try:
                self.session = self.store.record_attempt(
                    self.session, last, expected_revision=self.session.revision, previous=previous
                )
            except Exception as error:
                raise RuntimeError("Attempt was not persisted; stop and reopen session") from error
            used.append(last)
            attempt_started = time.perf_counter()
            error_type, error_code, elapsed_ms = None, None, None

        def record_error(error):
            nonlocal error_type, error_code, elapsed_ms
            if self.on_event:
                self.on_event({"type": "reset"})
            error_type = type(error).__name__
            if isinstance(error, LlmOutputError):
                error_code = error.code
            elif isinstance(error, ValidationError):
                error_code = "SCHEMA"
            elif isinstance(error, TimeoutError):
                error_code = "TIMEOUT"
            elif isinstance(error, (ConnectionError, OSError)):
                error_code = "GATEWAY"
            elapsed_ms = (time.perf_counter() - attempt_started) * 1000

        try:
            value = await call_with_retry(
                operation,
                record_attempt=record,
                attempts_remaining=2 - len(used),
                timeout=self.settings.timeout_seconds,
                backoff=not self.settings.offline,
                on_error=record_error,
            )
        except (ValueError, TimeoutError, ConnectionError, OSError) as error:
            if last:
                self.session = self.store.fail_attempt(
                    self.session,
                    outcome("ERROR"),
                    type(error).__name__,
                    expected_revision=self.session.revision,
                )
            raise
        return value, outcome("SUCCESS")

    async def analyze(self, state):
        self.session = state["session"]
        if self.session.pending_turn.phase == "COMPOSE":
            return {"session": self.session}
        self.status("Đang đọc yêu cầu và kiểm tra hồ sơ…")
        question = self.session.pending_question
        message = self.session.recent_messages[-1]
        profile = self.session.current_profile
        decision = self.session.pending_decision
        answer = decision_answer(message.text)
        normalized = normalized_answer(message.text)
        if (
            answer or (decision and normalized in AFFIRMATIONS | EXPLAIN_DECISION)
            or (not question and normalized in AFFIRMATIONS)
        ):
            candidate = profile
            explanation = []
            if answer:
                action, version = answer
                if action == "xác nhận" and version is None:
                    if evaluate_readiness(profile).can_confirm:
                        candidate = confirm_profile(profile, profile.version)
                elif (
                    decision and version == decision.profile_version == profile.version
                    and message.reply_to == decision.assistant_message_id
                ):
                    if action == "xác nhận" and decision.issue_id is None:
                        candidate = confirm_profile(profile, self.session.last_reviewed_version)
                    elif action != "xác nhận" and decision.issue_id:
                        data = profile.profile_data
                        issue = next((
                            i for i in data.conflicts + data.scope_issues
                            if i.id == decision.issue_id and i.status == "OPEN"
                        ), None)
                        if issue and decision.issue_fingerprint == issue_fingerprint(profile, issue.affected_fields):
                            candidate = resolve_chat_issue(
                                profile, issue, message, use_proposal=action == "chọn đề xuất"
                            ) or profile
                if candidate is profile and profile.status != "CONFIRMED":
                    explanation = [
                        "Hồ sơ còn nội dung cần làm rõ trước khi xác nhận."
                        if version is None else "Hãy trả lời theo câu hỏi dành cho hồ sơ hiện tại."
                    ]
            self.session = self.store.save_candidate(
                self.session, candidate, Analysis(acts=["ASK_EXPLANATION"], explanations=explanation),
                expected_revision=self.session.revision,
            )
            return {"session": self.session}
        analysis = None
        regenerate = message.text.strip().casefold() == REGENERATE_KEYWORDS
        if regenerate:
            analysis = Analysis(acts=["ASK_EXPLANATION"])
        elif question and wants_question_help(message.text):
            analysis = Analysis(acts=["ASK_SUGGESTIONS"])
        # An exact affirmation of the pending proposal does not need model interpretation.
        if question and normalized in AFFIRMATIONS and not message.text.rstrip().endswith("?"):
            previous = getattr(self.session.current_profile.profile_data.fields, question.field)
            if (
                question.reason == "UNCERTAIN"
                and isinstance(previous, FieldValue)
                and previous.status in {"TENTATIVE", "INFERRED"}
                and not previous.deferred
                and not previous.not_applicable
            ):
                analysis = Analysis(
                    acts=["ANSWER"],
                    patches=[
                        Patch(
                            field=question.field,
                            operation="ACCEPT",
                            value=FieldValue(
                                value=previous.value,
                                status="CONFIRMED",
                                origin="MIXED" if previous.origin in {"AI", "MIXED"} else "USER",
                                source_message_ids=[message.id],
                                source_quotes=[message.text],
                                clarification_needed=previous.clarification_needed,
                            ),
                        )
                    ],
                )
            elif (
                question.reason in {"EXPLORE", "REFINE"}
                and isinstance(previous, FieldValue)
                and (previous.value is None or question.reason == "REFINE")
                and not previous.deferred
                and not previous.not_applicable
            ):
                analysis = Analysis(
                    acts=["ASK_EXPLANATION"],
                    explanations=[
                        "Choose one of the suggestions or describe your own. "
                        "They are still open for discussion. You can also say you're unsure or use /skip."
                        if self.session.reply_language == "en"
                        else "Đây là câu hỏi khai thác ý tưởng. "
                        "Bạn hãy nêu hoặc chọn một nội dung cụ thể; "
                        "các gợi ý chưa được ghi thành dữ kiện. "
                        "Có thể trả lời 'chưa biết' hoặc /skip."
                    ],
                )
        if analysis is not None:
            candidate = apply_analysis(
                self.session.current_profile,
                analysis,
                self.session.source_messages + self.session.recent_messages,
            )
            self.session = self.store.save_candidate(
                self.session, candidate, analysis, expected_revision=self.session.revision
            )
            return {"session": self.session}
        context = self.context(phase="analyze")

        async def operation():
            started = time.perf_counter()
            try:
                raw = await self.llm.analyze(context)
            finally:
                self.timings["model_s"] += time.perf_counter() - started
            started = time.perf_counter()
            analysis = Analysis.model_validate(raw)
            try:
                candidate = apply_analysis(
                    self.session.current_profile, analysis, list(context.source_index.values())
                )
                if decision and decision.issue_id and decision.profile_version == profile.version:
                    changed = {
                        patch.field for patch in analysis.patches
                        if patch.operation == "REPLACE" and "CORRECT" in analysis.acts
                        and isinstance(patch.value, FieldValue)
                        and message.id in patch.value.source_message_ids
                        and getattr(candidate.profile_data.fields, patch.field).value
                        != getattr(profile.profile_data.fields, patch.field).value
                    }
                    if changed:
                        data = candidate.profile_data
                        for issue in data.conflicts + data.scope_issues:
                            if (
                                issue.id == decision.issue_id and issue.status == "OPEN"
                                and set(issue.affected_fields) <= changed
                                and not any(
                                    set(new.affected_fields).intersection(issue.affected_fields)
                                    for new in analysis.conflicts + analysis.scope_issues
                                )
                            ):
                                candidate = resolve_chat_issue(
                                    candidate, issue, message, use_proposal=False
                                ) or candidate
                                break
            except ValueError as error:
                if "exceeds" in str(error):
                    raise PermanentLlmError("Candidate exceeds profile size limit") from None
                raise
            self.timings["validation_s"] += time.perf_counter() - started
            return candidate, analysis

        (candidate, analysis), outcome = await self._call("ANALYZE", operation)
        self.session = self.store.save_candidate(
            self.session,
            candidate,
            analysis,
            outcome=outcome,
            expected_revision=self.session.revision,
        )
        return {"session": self.session}

    async def compose(self, state):
        self.session = state["session"]
        language = self.session.reply_language
        english = language == "en"
        self.status("Đang chuẩn bị câu trả lời…")
        pending = self.session.pending_turn
        candidate = pending.candidate
        analysis = pending.analysis
        suggestion_count = requested_suggestion_count(
            self.session.recent_messages[-1].text, analysis.acts
        )
        if suggestion_count:
            context = self.context(phase="compose", candidate=candidate)

            async def synthesize():
                started = time.perf_counter()
                try:
                    raw = await self.llm.compose(context, None)
                finally:
                    self.timings["model_s"] += time.perf_counter() - started
                if isinstance(raw, Composition):
                    raw = raw.model_dump()
                return validate_composition(raw, None, suggestion_count=suggestion_count)

            try:
                composition, outcome = await self._call("COMPOSE", synthesize)
            except (ValueError, TimeoutError, ConnectionError, OSError):
                focus = self.session.pending_question or choose_question(self.session, candidate)
                text = self.session.recent_messages[-1].text.casefold()
                labels = {
                    "domain": ("domain", "lĩnh vực"),
                    "topic": ("topic", "chủ đề"),
                    "research_problem": ("research_problem", "vấn đề"),
                    "outcome_measure": ("tiêu chí", "đo", "đánh giá"),
                    "expected_outcome": ("kết quả", "hiệu quả"),
                    "research_objective": ("mục tiêu",),
                    "comparison": ("so sánh", "đối chiếu"),
                    "context": ("bối cảnh",),
                    "target": ("đối tượng",),
                }
                if not (
                    focus
                    and focus.field in labels
                    and any(
                        word in text
                        for word in (*labels[focus.field], "chưa biết", "chưa rõ", "không biết")
                    )
                ):
                    raise
                reply = (
                    ("Could not generate suggestions with the model. You can use these options instead.\n" if english
                     else "Chưa tạo được gợi ý bằng model; dùng gợi ý local để làm rõ tiếp.\n")
                    + question_text(focus, candidate, option_limit=suggestion_count, language=language)
                )
                if self.settings.offline:
                    reply = "FAKE/OFFLINE\n" + reply
                return {
                    "session": self.session,
                    "prepared": {
                        "candidate": candidate,
                        "reply": reply,
                        "target": focus,
                        "outcome": None,
                        "reply_data": local_reply(focus, candidate, language=language),
                        "preserve_decision": True,
                    },
                }
            heading = (
                f"{suggestion_count} possible directions based on your current profile:"
                if english else f"{suggestion_count} hướng gợi ý từ hồ sơ hiện có (chưa xác nhận):"
            )
            next_step = (
                "You can choose a direction, combine them, or ask for changes."
                if english else "Bạn có thể chọn một hướng, kết hợp hoặc yêu cầu điều chỉnh."
            )
            reply = f"{heading}\n\n{render_research_suggestions(composition.options)}\n\n{next_step}"
            if self.settings.offline:
                reply = "FAKE/OFFLINE\n" + reply
            return {
                "session": self.session,
                "prepared": {
                    "candidate": candidate,
                    "reply": reply,
                    "target": self.session.pending_question,
                    "outcome": outcome,
                    "reply_data": Reply(
                        kind="SUGGESTIONS",
                        options=composition.options,
                        explanation=composition.explanation,
                    ),
                    "preserve_decision": True,
                },
            }
        regenerate = (
            self.session.recent_messages[-1].text.strip().casefold() == REGENERATE_KEYWORDS
            and evaluate_readiness(candidate).can_confirm
        )
        explanation_only = analysis.acts == ["ASK_EXPLANATION"] and not regenerate
        if explanation_only and analysis.explanations and candidate.id == self.session.current_profile.id:
            target = self.session.pending_question
            explanation = "\n".join(analysis.explanations).strip()
            reply_data = local_reply(target, candidate, language=language) if target else Reply(kind="NOTICE")
            reply_data.explanation = explanation
            reply = f"{explanation}\n\n{question_text(target, candidate, language=language)}" if target else explanation
            if self.settings.offline:
                reply = "FAKE/OFFLINE\n" + reply
            return {
                "session": self.session,
                "prepared": {
                    "candidate": candidate, "reply": reply, "target": target, "outcome": None,
                    "reply_data": reply_data, "preserve_decision": True,
                },
            }
        target = choose_question(self.session, candidate)
        data = candidate.profile_data
        issue = next((i for i in data.conflicts + data.scope_issues if i.status == "OPEN"), None)
        if issue:
            issue_text, shortened = limit_main_reply(render_issue(candidate, issue))
            return {
                "session": self.session,
                "prepared": {
                    "candidate": candidate,
                    "reply": issue_text,
                    "target": target,
                    "outcome": None,
                    "reply_data": Reply(kind="REVIEW", explanation="\n".join(analysis.explanations)),
                    "decision": None if shortened else issue,
                },
            }
        ready = evaluate_readiness(candidate).can_confirm
        if explanation_only and ready:
            target = None
        explanation = "\n".join(analysis.explanations)
        reply_data = local_reply(target, candidate, language=language)
        outcome = None
        needs_keywords = not keywords_current(candidate) and ready
        if not explanation_only and (
            (
                target
                and (
                    self.settings.compose_questions
                    or target.field in (*REQUIRED_FIELDS, *EXPLORATION_FIELDS)
                )
            )
            or needs_keywords
        ):
            context = self.context(phase="compose", candidate=candidate, target=target)

            async def operation():
                started = time.perf_counter()
                try:
                    raw = await self.llm.compose(context, target)
                finally:
                    self.timings["model_s"] += time.perf_counter() - started
                started = time.perf_counter()
                composition = Composition.model_validate(raw)
                if target is None and (composition.question or composition.options):
                    raise ValueError("Compose cannot ask without a target")
                if needs_keywords and target is None and not composition.search_keywords.limited().core_terms:
                    raise LlmOutputError("MISSING_KEYWORDS", "LLM returned no core keywords")
                self.timings["validation_s"] += time.perf_counter() - started
                return composition

            try:
                composition, outcome = await self._call("COMPOSE", operation)
                explanation = composition.explanation or explanation
                if needs_keywords and composition.search_keywords.limited().core_terms:
                    candidate = candidate.model_copy(deep=True)
                    candidate.profile_data.search_keywords = composition.search_keywords.limited()
                    candidate.profile_data.keyword_state = "CURRENT"
                    candidate.profile_data.keyword_version = candidate.version
                question = (
                    composition.question or question_text(target, candidate, language=language)
                    if target
                    else ""
                )
                if (
                    target
                    and target.field in (*REQUIRED_FIELDS, *EXPLORATION_FIELDS)
                    and len(composition.options) < 2
                ):
                    question = question_text(target, candidate, language=language)
                elif target and composition.options:
                    question += "\n" + render_suggestions(composition.options, language=language)
                if target and not (
                    target.field in (*REQUIRED_FIELDS, *EXPLORATION_FIELDS)
                    and len(composition.options) < 2
                ):
                    reply_data.question = composition.question or question_text(target, candidate, language=language)
                    reply_data.options = composition.options
            except (ValueError, TimeoutError, ConnectionError, OSError):
                if target is None:
                    explanation += "\nChưa tạo được từ khóa tìm kiếm."
                    question = ""
                else:
                    explanation += (
                        "\nYou can use the suggestions below to continue." if english
                        else "\nBạn có thể dùng các gợi ý dưới đây để tiếp tục."
                    )
                    question = question_text(target, candidate, language=language)
        elif explanation_only and target is None:
            just_confirmed = candidate.status == "CONFIRMED" and self.session.current_profile.status != "CONFIRMED"
            if just_confirmed:
                reply_data = Reply(kind="NOTICE", options=["Tìm bài báo"])
            else:
                reply_data = Reply(kind="NOTICE")
                explanation = explanation.strip() or (
                    "What else would you like me to explain?" if english else "Bạn muốn mình giải thích thêm điều gì?"
                )
            question = ""
        else:
            question = question_text(target, candidate, language=language) if target else render_review(candidate)
        decision = None
        if ready and target is None:
            question = render_review(candidate)
            if candidate.status != "CONFIRMED":
                decision = "CONFIRM"
        elif target:
            reply_data.kind = "REVIEW"
        reply, shortened = limit_main_reply(question)
        if shortened:
            decision = None
        reply_data.explanation = explanation
        if self.settings.offline:
            reply = "FAKE/OFFLINE\n" + reply
        return {
            "session": self.session,
            "prepared": {
                "candidate": candidate,
                "reply": reply,
                "target": target,
                "outcome": outcome,
                "reply_data": reply_data,
                "decision": decision,
            },
        }

    async def commit(self, state):
        self.status("Đang lưu câu trả lời và hồ sơ…")
        prepared = state["prepared"]
        self.session = normalize_question_history(state["session"], prepared["candidate"])
        result = self.store.commit_turn(
            self.session,
            prepared["candidate"],
            prepared["reply"],
            prepared["target"],
            outcome=prepared["outcome"],
            expected_revision=self.session.revision,
            reply_data=prepared.get("reply_data"),
            decision=prepared.get("decision"),
            preserve_decision=prepared.get("preserve_decision", False),
        )
        self.session = result.session
        return {"session": result.session, "result": result}


def build_graph(llm, store, settings, on_event=None):
    engine = TurnEngine(llm, store, settings, on_event)
    graph = StateGraph(GraphState)
    graph.add_node("analyze", engine.analyze)
    graph.add_node("compose", engine.compose)
    graph.add_node("commit", engine.commit)
    graph.add_edge(START, "analyze")
    graph.add_edge("analyze", "compose")
    graph.add_edge("compose", "commit")
    graph.add_edge("commit", END)
    compiled = graph.compile()
    # Also expose the same nodes for the paired direct-call benchmark.
    compiled.turn_engine = engine
    return compiled
