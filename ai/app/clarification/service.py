import time

from .context import build_context
from .intents import REGENERATE_KEYWORDS
from .models import Message, TurnResult
from .rules import unresolved_required_fields


class ClarificationService:
    def __init__(self, graph, store, settings):
        self.graph, self.store, self.settings = graph, store, settings
        self.displayed_issues = {}

    async def handle(self, session, client_turn_id, text):
        if self.settings.api_key and self.settings.api_key.get_secret_value() in text:
            raise ValueError("Không nhập API key vào hội thoại; dùng biến môi trường")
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
            raise ValueError("Có lượt đang chờ: dùng /retry, /cancel hoặc /exit")
        if not text.strip() or len(text) > 8000:
            raise ValueError("Input phải có 1–8000 ký tự")
        if (
            session.user_message_count >= 20
            and text.strip().casefold() != REGENERATE_KEYWORDS
            and not unresolved_required_fields(session.current_profile)
        ):
            raise ValueError("Đã hết 20 lượt; dùng /set, /resolve, /review, /confirm")
        if not self.settings.offline:
            self.settings.require_api_key()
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
            raise ValueError("Không có lượt pending")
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
            raise ValueError("Không có lượt pending")
        if not self.settings.offline:
            self.settings.require_api_key()
        session = self.store.restart_episode(session, expected_revision=session.revision)
        return await self.resume_pending(session)

    def cancel(self, session, command_id):
        session = self.store.cancel_turn(session, command_id, expected_revision=session.revision)
        return TurnResult(
            session=session, display_text="Đã hủy lượt pending; ngân sách đã dùng được giữ nguyên."
        )

    def apply_local_command(self, session, command):
        from .local_commands import apply_command

        if self.settings.api_key and self.settings.api_key.get_secret_value() in command.raw_text:
            raise ValueError("Không ghi API key vào hồ sơ")
        return apply_command(self, session, command)
