import time

from .context import build_context
from .intents import session_decision_answer
from .models import Message, TurnResult
from .rules import chat_budget_exhausted


class ClarificationService:
    def __init__(self, graph, store, settings):
        self.graph, self.store, self.settings = graph, store, settings
        self.displayed_issues = {}

    async def handle(self, session, client_turn_id, text):
        if self.settings.api_key and self.settings.api_key.get_secret_value() in text:
            raise ValueError("Do not enter API keys in the conversation; use environment variables")
        existing = self.store.get_turn(client_turn_id)
        if existing:
            session = self.store.accept_turn(
                session, client_turn_id, text, expected_revision=session.revision
            )
            result = self.store.completed_result(session, client_turn_id)
            if result:
                return result
            return await self.resume_pending(session)
        if session.pending_turn:
            raise ValueError("A turn is pending: use /retry, /cancel or /exit")
        if not text.strip() or len(text) > 8000:
            raise ValueError("Input must be 1–8000 characters")
        if chat_budget_exhausted(session, text):
            raise ValueError("All 20 turns are used; use /set, /resolve, /review, /confirm")
        if not self.settings.offline:
            self.settings.require_api_key()
        if not session_decision_answer(session, text):
            probe = session.model_copy(deep=True)
            probe.recent_messages = (
                probe.recent_messages
                + [Message(sequence=self.store.next_sequence(), role="USER", text=text)]
            )[-6:]
            started = time.perf_counter()
            build_context(probe, phase="analyze")
            self.graph.turn_engine.timings["context_s"] += time.perf_counter() - started
        session = self.store.accept_turn(
            session, client_turn_id, text, expected_revision=session.revision
        )
        return await self.resume_pending(session)

    async def resume_pending(self, session):
        import asyncio

        from langgraph.errors import NodeCancelledError
        from langsmith import tracing_context

        if not session.pending_turn:
            raise ValueError("No pending turn")
        if not self.settings.offline:
            self.settings.require_api_key()
        try:
            with tracing_context(enabled=False):
                result = await self.graph.ainvoke({"session": session}, {"recursion_limit": 16})
        except NodeCancelledError as error:
            raise asyncio.CancelledError() from error
        return result["result"]

    async def retry(self, session):
        if not session.pending_turn:
            raise ValueError("No pending turn")
        if not self.settings.offline:
            self.settings.require_api_key()
        session = self.store.restart_episode(session, expected_revision=session.revision)
        return await self.resume_pending(session)

    def cancel(self, session, command_id):
        session = self.store.cancel_turn(session, command_id, expected_revision=session.revision)
        return TurnResult(
            session=session, display_text="Cancelled the pending turn; the budget already used is kept."
        )

    def apply_local_command(self, session, command, *, profile_version=None, refreshed_keywords=None):
        from .local_commands import apply_command

        if self.settings.api_key and self.settings.api_key.get_secret_value() in command.raw_text:
            raise ValueError("Do not write API keys into the profile")
        return apply_command(
            self, session, command, profile_version=profile_version, refreshed_keywords=refreshed_keywords
        )
