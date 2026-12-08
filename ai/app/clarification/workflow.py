"""A finite LangGraph; SQLite is the sole durable owner of recovery state."""

import asyncio
import json
import time
from itertools import chain
from typing import TypedDict

import httpx
from langchain_core.messages import AIMessage, AnyMessage, ToolMessage
from langchain_core.tools import tool
from langgraph.graph import END, START, StateGraph
from langgraph.prebuilt import ToolNode, ToolRuntime
from pydantic import ValidationError

from .context import build_context
from .intents import (
    AFFIRMATIONS, EXPLAIN_DECISION, is_regenerate_keywords, normalized_answer, session_decision_answer,
    requested_suggestion_count, wants_question_help,
)
from .llm import LlmOutputError, PermanentLlmError, call_with_retry, validate_composition
from .models import Analysis, Attempt, Composition, FieldValue, Patch, QuestionTarget, Reply, Session, WebLookupRequest, WebRefinement, WebSearchCall
from .profile_guidance import EXPLORATION_FIELDS
from .question_policy import choose_question, normalize_question_history
from .rendering import (
    local_reply,
    limit_main_reply,
    render_web_citations,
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
from .web_search import EXTERNAL_LINK, TavilyWebSearch, public_query

WEB_LOOKUP_TIMEOUT_SECONDS = 6

class GraphState(TypedDict, total=False):
    session: Session
    analyze_next: str
    messages: list[AnyMessage]
    prepared: dict
    result: object


def clarification_focus(analysis):
    focus = analysis.clarification_focus
    if (focus and focus.question.strip() and not EXTERNAL_LINK.search(focus.question)
            and not set(analysis.acts) & {"OFF_TOPIC", "REJECT_PROPOSAL", "DEFER"}):
        return focus
    return None


def _previous_turn_was_focus(session: Session) -> bool:
    pending = session.pending_question
    if not pending:
        return False
    return any(
        message.role == "USER" and str(message.id) == pending.context_revision
        for message in session.recent_messages[:-1]
    )


class TurnEngine:
    def __init__(self, llm, store, settings, on_event=None, web_search=None):
        self.llm, self.store, self.settings = llm, store, settings
        self.session = None
        self.on_event = on_event
        key = settings.web_search_api_key
        self.web_search = web_search if web_search is not None else TavilyWebSearch(
            key.get_secret_value() if key else None,
        )
        self.timings = {"context_s": 0.0, "model_s": 0.0, "validation_s": 0.0}

    def status(self, text):
        if self.on_event:
            self.on_event({"type": "status", "text": text})

    def context(self, *, phase, candidate=None, target=None, focus=None, web_history=()):
        started = time.perf_counter()
        try:
            recent = self.session.recent_messages
            history = self.store.history_before(recent[0].sequence) if recent else ()
            return build_context(self.session, phase=phase, candidate=candidate, target=target,
                                 history=history, focus=focus, web_history=web_history)
        finally:
            self.timings["context_s"] += time.perf_counter() - started

    async def lookup_sources(self, lookup):
        if not self.settings.web_search_enabled or self.settings.offline:
            return "blocked", []
        message = self.session.recent_messages[-1]
        previous_texts = chain(
            (self.session.original_idea,),
            (earlier.text for earlier in self.store.history_before(message.sequence) if earlier.role == "USER"),
        )
        query = public_query(lookup, message.text, self.settings, previous_texts)
        if not query:
            return "blocked", []
        self.status("Looking up public terminology…")
        try:
            async with asyncio.timeout(WEB_LOOKUP_TIMEOUT_SECONDS):
                try:
                    sources = await self.web_search.search(query)
                except (httpx.TimeoutException, TimeoutError):
                    sources = await self.web_search.search(query)
            status = "found" if sources else "empty"
        except (httpx.TimeoutException, TimeoutError):
            sources, status = [], "timeout"
        except httpx.HTTPStatusError as error:
            sources, status = [], "rate_limited" if error.response.status_code == 429 else "unavailable"
        except (httpx.HTTPError, ValueError):
            sources, status = [], "unavailable"
        return status, sources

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
                attempts_remaining=1 if phase == "ANALYZE_WEB" else 2 - len(used),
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
            analysis = self.session.pending_turn.analysis
            next_node = "compose"
            if analysis.web_lookup and analysis.web_call_id:
                history = self.store.web_call_history(self.session)
                if (not history or history[-1][0] != analysis.web_call_id
                        or await self._analyze_web_result(history)):
                    next_node = "tool"
            return self._analyze_route(next_node)
        self.status("Reading the request and checking the profile…")
        question = self.session.pending_question
        message = self.session.recent_messages[-1]
        profile = self.session.current_profile
        decision = self.session.pending_decision
        answer = session_decision_answer(self.session, message.text)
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
                    english = self.session.reply_language == "en"
                    explanation = [
                        ("The profile still has details to clarify before it can be confirmed." if english
                         else "Hồ sơ còn nội dung cần làm rõ trước khi xác nhận.")
                        if version is None else
                        ("Please answer the question for the current profile." if english
                         else "Hãy trả lời theo câu hỏi dành cho hồ sơ hiện tại.")
                    ]
            self.session = self.store.save_candidate(
                self.session, candidate, Analysis(acts=["ASK_EXPLANATION"], explanations=explanation),
                expected_revision=self.session.revision,
            )
            return {"session": self.session}
        analysis = None
        regenerate = is_regenerate_keywords(message.text)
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
        if _previous_turn_was_focus(self.session) and (analysis.clarification_focus or analysis.web_lookup):
            analysis = analysis.model_copy(
                update={"clarification_focus": None, "web_lookup": None, "web_call_id": None}
            )
        self.session = self.store.save_candidate(
            self.session,
            candidate,
            analysis,
            outcome=outcome,
            expected_revision=self.session.revision,
        )
        return self._analyze_route("tool" if analysis.web_lookup and analysis.web_call_id else "compose")

    def _analyze_route(self, next_node):
        result = {"session": self.session, "analyze_next": next_node}
        if next_node == "tool":
            analysis = self.session.pending_turn.analysis
            result["messages"] = [AIMessage(content="", tool_calls=[{
                "name": "web_search", "id": analysis.web_call_id,
                "args": {"lookup": analysis.web_lookup.model_dump(mode="json")},
            }])]
        return result

    async def execute_web_search(self, session, call):
        self.session = session
        pending = self.session.pending_turn
        analysis, candidate = pending.analysis, pending.candidate
        history = self.store.web_call_history(session)
        if not self.store.reserve_web_call(self.session, call):
            _, _, status, sources = next(row for row in history if row[0] == call.id)
            return status, sources
        started = time.perf_counter()
        previous = self.store.legacy_web_lookup(self.session) if not history else None
        if previous:
            status, sources = previous
        elif (clarification_focus(analysis)
                and not requested_suggestion_count(self.session.recent_messages[-1].text, analysis.acts)
                and not any(issue.status == "OPEN" for issue in (
                    candidate.profile_data.conflicts + candidate.profile_data.scope_issues
                ))):
            status, sources = await self.lookup_sources(call.lookup)
        else:
            status, sources = "blocked", []
        self.store.finish_web_call(
            self.session, call.id, sources, status=status, elapsed_ms=(time.perf_counter() - started) * 1000,
        )
        return status, sources

    async def _analyze_web_result(self, history):
        pending = self.session.pending_turn
        analysis, candidate = pending.analysis, pending.candidate
        source_count = sum(len(sources) for _, _, _, sources in history)
        call_ids = {call_id for call_id, _, _, _ in history}
        self.status("Analyzing lookup results…")

        async def operation():
            started = time.perf_counter()
            try:
                raw = await self.llm.analyze(context)
            finally:
                self.timings["model_s"] += time.perf_counter() - started
            if isinstance(raw, WebSearchCall):
                if raw.id in call_ids:
                    raise LlmOutputError("DUPLICATE_TOOL_CALL", "Web search must use a new tool call ID")
                return raw
            result = WebRefinement.model_validate(raw)
            if (EXTERNAL_LINK.search(result.question or "")
                    or any(index > source_count for index in result.web_source_ids)):
                raise LlmOutputError("INVALID_SOURCE", "Refinement must cite known source IDs")
            return result if (result.question or "").strip() and (not source_count or result.web_source_ids) else None

        try:
            context = self.context(phase="refine", candidate=candidate, focus=analysis.clarification_focus,
                                   web_history=history)
            result, outcome = await self._call("ANALYZE_WEB", operation)
        except (ValueError, TimeoutError, ConnectionError, OSError):
            return False
        if isinstance(result, WebSearchCall):
            updates = {"web_lookup": result.lookup, "web_call_id": result.id}
        else:
            updates = {"web_lookup": None, "web_call_id": None, "web_refinement": result}
        analysis = analysis.model_copy(update=updates)
        self.session = self.store.save_candidate(
            self.session, candidate, analysis, outcome=outcome, expected_revision=self.session.revision,
        )
        return isinstance(result, WebSearchCall)

    async def compose(self, state):
        self.session = state["session"]
        language = self.session.reply_language
        english = language == "en"
        self.status("Preparing the reply…")
        pending = self.session.pending_turn
        candidate = pending.candidate
        analysis = pending.analysis
        suggestion_count = requested_suggestion_count(
            self.session.recent_messages[-1].text, analysis.acts
        )
        if suggestion_count:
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
                context = self.context(phase="compose", candidate=candidate)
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
            is_regenerate_keywords(self.session.recent_messages[-1].text)
            and evaluate_readiness(candidate).can_confirm
        )
        focus = None if regenerate or _previous_turn_was_focus(self.session) else clarification_focus(analysis)
        explanation_only = analysis.acts == ["ASK_EXPLANATION"] and not regenerate and not focus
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
            issue_text, shortened = limit_main_reply(render_issue(candidate, issue, language=language), language=language)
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
        cited_sources = {}
        unused_sources = []
        lookup_term = ""
        if focus:
            if refinement := analysis.web_refinement:
                if refinement.web_source_ids:
                    history = self.store.web_call_history(self.session)
                    lookup_term = next((lookup["term"] for _, lookup, _, results in history if results), "")
                    sources = [source for _, _, _, results in history for source in results]
                    if not history:
                        _, sources = self.store.legacy_web_lookup(self.session) or ("empty", [])
                    cited_sources = {index: sources[index - 1] for index in refinement.web_source_ids}
                focus = refinement
            target = QuestionTarget(
                field=focus.field, reason="MISSING" if focus.field == "constraints" else "REFINE",
                context_revision=str(self.session.recent_messages[-1].id),
            )
        ready = evaluate_readiness(candidate).can_confirm
        if explanation_only and ready:
            target = None
        explanation = "\n".join(analysis.explanations)
        reply_data = local_reply(target, candidate, language=language)
        outcome = None
        needs_keywords = not focus and not keywords_current(candidate) and ready
        if focus:
            question, unused_sources = render_web_citations(focus.question, cited_sources, lookup_term)
            reply_data.question = question
            reply_data.options = []
            explanation = ""
        elif not explanation_only and (
            (
                target
                and (
                    self.settings.compose_questions
                    or target.field in (*REQUIRED_FIELDS, *EXPLORATION_FIELDS)
                )
            )
            or needs_keywords
        ):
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
                context = self.context(phase="compose", candidate=candidate, target=target)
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
                    question += "\n\n" + render_suggestions(composition.options, language=language)
                if target and not (
                    target.field in (*REQUIRED_FIELDS, *EXPLORATION_FIELDS) and len(composition.options) < 2
                ):
                    reply_data.question = composition.question or question_text(target, candidate, language=language)
                    reply_data.options = composition.options
            except (ValueError, TimeoutError, ConnectionError, OSError):
                if target is None:
                    explanation += (
                        "\nCould not generate search keywords." if english
                        else "\nChưa tạo được từ khóa tìm kiếm."
                    )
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
                reply_data = Reply(kind="NOTICE", options=["Find papers" if english else "Tìm bài báo"])
            else:
                reply_data = Reply(kind="NOTICE")
                explanation = explanation.strip() or (
                    "What else would you like me to explain?" if english else "Bạn muốn mình giải thích thêm điều gì?"
                )
            question = ""
        else:
            question = (
                question_text(target, candidate, language=language) if target
                else render_review(candidate, language=language)
            )
        decision = None
        if ready and target is None:
            if candidate.status != "CONFIRMED":
                question = ""
                decision = "CONFIRM"
            else:
                question = render_review(candidate, language=language)
        elif target:
            reply_data.kind = "REVIEW"
        reply, shortened = limit_main_reply(question, language=language)
        if unused_sources:
            links = ", ".join(f"[{index}](<{source.url}>)" for index, source in enumerate(unused_sources, 1))
            reply += f"\n\n{'Lookup sources' if english else 'Nguồn tra cứu'} {links}"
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
        self.status("Saving the reply and profile…")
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


def build_graph(llm, store, settings, on_event=None, web_search=None):
    engine = TurnEngine(llm, store, settings, on_event, web_search)

    @tool("web_search")
    async def run_web_search(lookup: WebLookupRequest, runtime: ToolRuntime) -> ToolMessage:
        """Look up one public entity using Tavily."""
        call = WebSearchCall(id=runtime.tool_call_id, lookup=lookup)
        status, sources = await engine.execute_web_search(runtime.state["session"], call)
        return ToolMessage(
            content=json.dumps({"status": status, "sources": [source.model_dump(mode="json") for source in sources]}, ensure_ascii=False),
            tool_call_id=call.id, name="web_search", status="success" if status in {"found", "empty"} else "error",
        )

    graph = StateGraph(GraphState)
    graph.add_node("analyze", engine.analyze)
    graph.add_node("tool", ToolNode([run_web_search], handle_tool_errors=False))
    graph.add_node("compose", engine.compose)
    graph.add_node("commit", engine.commit)
    graph.add_edge(START, "analyze")
    graph.add_conditional_edges(
        "analyze", lambda state: state.get("analyze_next", "compose"), ["tool", "compose"],
    )
    graph.add_edge("tool", "analyze")
    graph.add_edge("compose", "commit")
    graph.add_edge("commit", END)
    compiled = graph.compile()
    # Also expose the same nodes for the paired direct-call benchmark.
    compiled.turn_engine = engine
    return compiled
