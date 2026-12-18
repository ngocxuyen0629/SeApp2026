"""A finite LangGraph; SQLite is the sole durable owner of recovery state."""

import asyncio
import json
import time
from typing import TypedDict

import httpx
from langgraph.graph import END, START, StateGraph
from pydantic import ValidationError

from .context import build_context
from .intents import (
    AFFIRMATIONS, EXPLAIN_DECISION, is_regenerate_keywords, normalized_answer, session_decision_answer,
)
from .llm import LlmOutputError, PermanentLlmError, call_with_retry
from .models import Analysis, Attempt, Composition, FieldValue, GroundedComposition, Patch, Reply, Session
from .profile_guidance import EXPLORATION_FIELDS, open_questions
from .question_policy import choose_question, normalize_question_history
from .rendering import (
    local_reply,
    limit_main_reply,
    plain_markdown,
    render_grounded_answer,
    question_text,
    render_issue,
    render_review,
    render_suggestions,
)
from .rules import (
    REQUIRED_FIELDS, apply_analysis, canonical_payload, confirm_profile, evaluate_readiness,
    issue_fingerprint, resolve_chat_issue,
)
from .search import keywords_current, paper_queries, validate_search_keywords
from .web_search import TavilyWebSearch, merge_sources, public_queries, rank_sources

WEB_SEARCH_TIMEOUT_SECONDS = 8


class GraphState(TypedDict, total=False):
    session: Session
    prepared: dict
    result: object


class TurnEngine:
    def __init__(self, llm, store, settings, on_event=None, web_search=None):
        self.llm, self.store, self.settings = llm, store, settings
        self.session = None
        self.on_event = on_event
        key = settings.web_search_api_key
        self._owns_web_search = web_search is None
        self.web_search = web_search if web_search is not None else TavilyWebSearch(
            key.get_secret_value() if key else None,
        )
        self.timings = {"context_s": 0.0, "model_s": 0.0, "validation_s": 0.0}
        self.turn_steps: list[str] = []
        self._steps_turn_id = None

    def configure_web_search(self, cache) -> None:
        if isinstance(self.web_search, TavilyWebSearch):
            if cache is not None:
                self.web_search._cache = cache
            if self._owns_web_search:
                self.web_search._reuse_client = True

    async def aclose(self) -> None:
        if hasattr(self.web_search, "aclose"):
            await self.web_search.aclose()

    def status(self, text):
        cleaned = (text or "").strip()
        if cleaned and (not self.turn_steps or self.turn_steps[-1] != cleaned) and len(self.turn_steps) < 20:
            self.turn_steps.append(cleaned)
        if self.on_event:
            self.on_event({"type": "status", "text": text})

    def context(self, *, phase, candidate=None, target=None,
                generate_keywords=None, allow_reply=False, grounding=(), ambiguity=None):
        started = time.perf_counter()
        try:
            recent = self.session.recent_messages
            history = self.store.history_before(recent[0].sequence) if recent else ()
            catalog = self.store.web_source_catalog() if phase == "analyze" and self.web_enabled else None
            restrictions = self.store.restricted_terms() if catalog is not None else []
            return build_context(self.session, phase=phase, candidate=candidate, target=target,
                                 history=history, source_catalog=catalog,
                                 restricted_terms=tuple(term.quote for term in restrictions),
                                 generate_keywords=generate_keywords, allow_reply=allow_reply,
                                 grounding=grounding, ambiguity=ambiguity)
        finally:
            self.timings["context_s"] += time.perf_counter() - started

    @property
    def web_enabled(self):
        return self.settings.web_search_enabled and not self.settings.offline

    def remember_restrictions(self, analysis):
        excerpts = analysis.restricted_terms
        if not excerpts:
            return
        messages = {message.id: message for message in self.store.get_messages(
            [excerpt.message_id for excerpt in excerpts]
        )}
        verified = [
            excerpt for excerpt in excerpts if (
                (message := messages.get(excerpt.message_id)) and message.role == "USER"
                and excerpt.quote.strip() and excerpt.quote in message.text
            )
        ]
        self.store.remember_restrictions(verified)
        return len(verified) == len(excerpts)

    async def retrieve_evidence(self, analysis):
        catalog = self.store.web_source_catalog()
        reuse_ids = list(analysis.reuse_source_ids)
        missing = []
        for need in analysis.information_needs:
            proof = need.support
            source = catalog.get(proof.source_id) if proof else None
            quote = " ".join(proof.quote.split()) if proof else ""
            if source and len(quote) >= 12 and quote in " ".join(source.snippet.split()):
                reuse_ids.append(proof.source_id)
            else:
                missing.append(need)
        reused = [catalog[key] for key in dict.fromkeys(reuse_ids) if key in catalog]
        if self.remember_restrictions(analysis) is False:
            return reused
        latest = self.session.recent_messages[-1]
        secrets = [key.get_secret_value() for key in (self.settings.api_key, self.settings.web_search_api_key) if key]
        searches = public_queries(
            missing, latest, catalog,
            [term.quote for term in self.store.restricted_terms()], secrets,
        )
        pending = []
        groups = [[] for _ in searches]
        for index, planned in enumerate(searches):
            query = planned.query
            result = self.store.web_query_result(self.session, query)
            if result and result[0] in {"found", "empty"}:
                groups[index] = result[1]
                continue
            options = {"prefer_primary": True} if planned.prefer_primary else {}
            cached = self.web_search.cached(query, **options) if hasattr(self.web_search, "cached") else None
            attempt = self.store.reserve_web_query(
                self.session, query, self.settings.web_request_budget, from_cache=cached is not None
            )
            if attempt is None:
                continue
            if cached is not None:
                groups[index] = cached
                self.store.finish_web_query(attempt, "found", cached)
            else:
                pending.append((index, query, attempt, options))

        timed_out = []

        async def search(index, query, attempt, options):
            try:
                sources = await self.web_search.search(query, **options)
                status = "found" if sources else "empty"
            except (TimeoutError, httpx.TimeoutException):
                sources, status = [], "timeout"
                timed_out.append((index, query, options))
            except httpx.HTTPStatusError as error:
                sources, status = [], "rate_limited" if error.response.status_code == 429 else "unavailable"
            except (httpx.HTTPError, OSError, ValueError):
                sources, status = [], "unavailable"
            except asyncio.CancelledError:
                self.store.finish_web_query(attempt, "interrupted", [])
                raise
            groups[index] = sources
            self.store.finish_web_query(attempt, status, sources)

        async def run_batch(batch):
            try:
                async with asyncio.timeout(WEB_SEARCH_TIMEOUT_SECONDS):
                    await asyncio.gather(*(search(*entry) for entry in batch))
            except TimeoutError:
                pass

        if pending:
            self.status("Checking web sources…")
            await run_batch(pending)
            # Only provider timeouts get one extra attempt within the session budget.
            retries = []
            for index, query, options in timed_out:
                attempt = self.store.reserve_web_query(self.session, query, self.settings.web_request_budget)
                if attempt is not None:
                    retries.append((index, query, attempt, options))
            if retries:
                self.status("Retrying timed-out web searches…")
                await run_batch(retries)

        # An in-flight turn created by an earlier release can use results it already fetched.
        if not searches and not reused and (analysis.web_lookup or analysis.web_refinement or analysis.grounding_query):
            groups = [sources for _, _, status, sources in self.store.web_call_history(self.session) if status == "found"]
            legacy = self.store.topic_grounding(self.session) or self.store.legacy_web_lookup(self.session)
            if legacy and legacy[0] == "found":
                groups.append(legacy[1])
        if searches:
            groups = [rank_sources(planned, sources) for planned, sources in zip(searches, groups, strict=True)]
        return merge_sources(groups, reused)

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
        turn_id = self.session.pending_turn.client_turn_id if self.session.pending_turn else None
        if self._steps_turn_id != turn_id:
            self._steps_turn_id = turn_id
            self.turn_steps = []
        if self.session.pending_turn.phase == "COMPOSE":
            return {"session": self.session}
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
            if self.web_enabled:
                # Never use the request fields when compaction removed the search authorization context.
                if not json.loads(context.payload).get("web_search_available"):
                    analysis = analysis.model_copy(update={"information_needs": [], "reuse_source_ids": []})
                self.remember_restrictions(analysis)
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
        self.status("Preparing the reply…")
        pending = self.session.pending_turn
        candidate = pending.candidate
        analysis = pending.analysis
        ready = evaluate_readiness(candidate).can_confirm
        regenerate = (
            is_regenerate_keywords(self.session.recent_messages[-1].text)
            and ready
        )
        local_turn = not any(attempt.logical_call == "ANALYZE" for attempt in pending.attempts)
        unchanged_profile = canonical_payload(candidate) == canonical_payload(self.session.current_profile)
        if local_turn and not regenerate and analysis.explanations and unchanged_profile:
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
        need = analysis.clarification_need
        legacy_focus = analysis.web_refinement or analysis.clarification_focus
        priority_field = (need.field if need else legacy_focus.field if legacy_focus else None)
        priority_reason = need.ambiguity if need else legacy_focus.question if legacy_focus else None
        if regenerate or local_turn or set(analysis.acts) & {"OFF_TOPIC", "REJECT_PROPOSAL", "DEFER"}:
            priority_field = None
        target = (
            self.session.pending_question
            if unchanged_profile and self.session.pending_question and not regenerate and not ready and not priority_field
            else choose_question(self.session, candidate, priority_field=priority_field, ambiguity=priority_reason)
        )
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
        if local_turn and not regenerate and ready:
            target = None
        just_confirmed = candidate.status == "CONFIRMED" and self.session.current_profile.status != "CONFIRMED"
        # A request for public evidence belongs to the new topic, even if the turn
        # also rejects or defers something in the previous topic.
        wants_web = self.web_enabled and bool(analysis.information_needs or analysis.reuse_source_ids)
        # A factual reply does not consume the user's pending profile question.
        direct_reply = (
            wants_web and set(analysis.acts) == {"ASK_EXPLANATION"} and not priority_field
            and not local_turn and not regenerate and not just_confirmed
            and bool(self.store.web_source_catalog(limit=1))
        )
        if direct_reply:
            target = None
        confirm_only = ready and target is None and not wants_web and (
            local_turn or not unchanged_profile or regenerate or just_confirmed
            or (self.session.pending_decision is None and candidate.status != "CONFIRMED")
        )
        allow_question = target is not None or (not confirm_only and not local_turn)
        explanation = "\n".join(analysis.explanations) if local_turn else ""
        reply_data = local_reply(target, candidate, language=language) if target else Reply(kind="NOTICE")
        outcome = None
        restrictions = tuple(term.quote for term in self.store.restricted_terms()) if ready else ()
        needs_keywords = ready and (
            regenerate or (not keywords_current(candidate) and confirm_only
                           and (not just_confirmed or not paper_queries(candidate, restrictions)))
        )
        should_compose = needs_keywords or (not just_confirmed) and (
            not local_turn
            or regenerate
            or (
                target is not None
                and (
                    self.settings.compose_questions
                    or target.field in (*REQUIRED_FIELDS, *EXPLORATION_FIELDS)
                )
            )
            or needs_keywords
        )
        if just_confirmed and not needs_keywords:
            reply_data = Reply(kind="NOTICE", options=["Find papers" if english else "Tìm bài báo"])
            question = render_review(candidate, language=language)
        elif should_compose:
            can_retrieve = self.web_enabled and allow_question and not local_turn and not regenerate
            if not wants_web and set(analysis.acts) & {"OFF_TOPIC", "DEFER", "REJECT_PROPOSAL"}:
                can_retrieve = False
            sources = await self.retrieve_evidence(analysis) if can_retrieve else []

            async def operation():
                started = time.perf_counter()
                try:
                    raw = await self.llm.compose(context, target)
                finally:
                    self.timings["model_s"] += time.perf_counter() - started
                started = time.perf_counter()
                if isinstance(raw, GroundedComposition) or (isinstance(raw, dict) and "answer_blocks" in raw):
                    grounded = GroundedComposition.model_validate(raw)
                    composition = render_grounded_answer(grounded, context.visible_sources, english=english)
                else:
                    composition = Composition.model_validate(raw)
                if not allow_question and (composition.question or composition.options):
                    raise ValueError("Compose cannot ask without a target")
                if needs_keywords:
                    composition.search_keywords = validate_search_keywords(
                        candidate, composition.search_keywords, restrictions,
                    )
                    if target is None and not composition.search_keywords.queries:
                        raise LlmOutputError("MISSING_KEYWORDS", "LLM returned no usable paper queries")
                self.timings["validation_s"] += time.perf_counter() - started
                return composition

            try:
                context = self.context(
                    phase="compose", candidate=candidate, target=target,
                    generate_keywords=needs_keywords, allow_reply=(allow_question and target is None),
                    grounding=sources, ambiguity=priority_reason if priority_field else None,
                )
                composition, outcome = await self._call("COMPOSE", operation)
                explanation = composition.explanation or explanation
                if needs_keywords and composition.search_keywords.queries:
                    candidate = candidate.model_copy(deep=True)
                    candidate.profile_data.search_keywords = composition.search_keywords
                    candidate.profile_data.keyword_state = "CURRENT"
                    candidate.profile_data.keyword_version = candidate.version
                question = (
                    composition.question
                    or (question_text(target, candidate, language=language) if target else "")
                    if allow_question
                    else ""
                )
                if allow_question and composition.options:
                    prefix = f"{question}\n\n" if question else ""
                    question = prefix + render_suggestions(composition.options, language=language)
                if allow_question:
                    reply_data.question = composition.question or (
                        question_text(target, candidate, language=language) if target else None
                    )
                    reply_data.options = composition.options
            except (ValueError, TimeoutError, ConnectionError, OSError):
                if target is None:
                    if needs_keywords:
                        explanation += (
                            "\nCould not generate search keywords." if english
                            else "\nChưa tạo được từ khóa tìm kiếm."
                        )
                        question = ""
                    else:
                        question = (
                            "Could not generate a reply right now. Please try again or describe what you want to adjust."
                            if english
                            else "Hiện chưa tạo được câu trả lời. Bạn hãy thử lại hoặc nêu phần muốn điều chỉnh."
                        )
                else:
                    explanation += (
                        "\nYou can use the suggestions below to continue." if english
                        else "\nBạn có thể dùng các gợi ý dưới đây để tiếp tục."
                    )
                    question = (
                        plain_markdown(legacy_focus.question)
                        if legacy_focus and legacy_focus.question and priority_field == target.field
                        else question_text(target, candidate, language=language)
                    )
                    reply_data.question = question
        else:
            question = (
                question_text(target, candidate, language=language) if target
                else render_review(candidate, language=language)
            )
        decision = None
        if just_confirmed:
            pass
        elif confirm_only:
            if candidate.status != "CONFIRMED":
                question = ""
                decision = "CONFIRM"
            else:
                question = render_review(candidate, language=language)
        elif target:
            reply_data.kind = "REVIEW"
        elif allow_question and not question.strip():
            question = explanation.strip() or render_review(candidate, language=language)
        reply, shortened = limit_main_reply(question, language=language)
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
                "target": self.session.pending_question if direct_reply and unchanged_profile else target,
                "outcome": outcome,
                "reply_data": reply_data,
                "decision": decision,
                "preserve_decision": unchanged_profile and not confirm_only,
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
            steps=list(self.turn_steps[:20]),
        )
        self.session = result.session
        return {"session": result.session, "result": result}


def build_graph(llm, store, settings, on_event=None, web_search=None):
    engine = TurnEngine(llm, store, settings, on_event, web_search)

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
