"""Request-scoped stores/graphs with lifespan-owned LLM connection pools."""

import asyncio
import hashlib
import json
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path

from filelock import FileLock, Timeout
import httpx
from langgraph.errors import GraphRecursionError

from ..core.errors import ApiProblem
from .schemas import (
    ActionRequest,
    QuestionView,
    SessionView,
    pending_view,
    profile_view,
)
from .models import LocalCommand, Reply
from .offline import OfflineLlmClient
from .rules import REQUIRED_FIELDS, evaluate_readiness, issue_fingerprint
from .search import initial_search_query
from .service import ClarificationService
from .store import SqliteSessionStore
from .workflow import build_graph


class ApiRuntime:
    def __init__(self, settings, data_dir: Path, service_key, llm_factory=None):
        self.settings = settings
        self.data_dir = Path(data_dir).resolve()
        self.service_key = service_key
        self.llm_factory = llm_factory
        self.http_client = None
        self.http_async_client = None
        self.llm_loop = None

    @asynccontextmanager
    async def lifespan(self, _app):
        # Human replies usually arrive later than httpx's default 5-second idle limit.
        limits = httpx.Limits(keepalive_expiry=300)
        with httpx.Client(limits=limits) as client:
            async with httpx.AsyncClient(limits=limits) as async_client:
                self.http_client = client
                self.http_async_client = async_client
                self.llm_loop = asyncio.get_running_loop()
                try:
                    yield
                finally:
                    self.http_client = self.http_async_client = self.llm_loop = None

    def reject_secrets(self, text):
        secrets = [self.service_key]
        secrets.extend(
            key.get_secret_value() for key in (self.settings.api_key, self.settings.web_search_api_key) if key
        )
        if any(secret and secret in text for secret in secrets):
            raise ApiProblem(
                400, "SECRET_IN_INPUT", "Không gửi khóa dịch vụ vào dữ liệu hội thoại."
            )

    @contextmanager
    def locked(self, project_id, session_id):
        store = SqliteSessionStore(self.data_dir)
        try:
            if not store.directory(session_id).is_dir():
                raise ApiProblem(404, "SESSION_NOT_FOUND", "Không tìm thấy phiên.")
            with store.lock(session_id).acquire(timeout=0):
                session = store.load(session_id)
                if session.project_id != project_id:
                    raise ApiProblem(404, "SESSION_NOT_FOUND", "Không tìm thấy phiên.")
                yield store, session
        except Timeout:
            raise ApiProblem(409, "SESSION_BUSY", "Phiên đang được xử lý; hãy thử lại.") from None
        except (sqlite3.Error, OSError):
            raise ApiProblem(
                503, "STORAGE_UNAVAILABLE", "Không truy cập được dữ liệu phiên."
            ) from None
        except ValueError:
            raise ApiProblem(
                503, "INVALID_SESSION_DATA", "Dữ liệu phiên cần được kiểm tra."
            ) from None
        finally:
            store.close()

    def view(self, store, session, result=None, notice=None):
        profile = session.current_profile
        reply, text = None, None
        messages = store.messages(limit=1, active_only=True)
        if messages and messages[-1].role == "ASSISTANT":
            latest = messages[-1]
            if latest.related_profile_id == profile.id:
                reply, text = latest.reply, latest.text
        if result is not None:
            reply, text = result.reply, result.display_text
        if notice is not None:
            reply, text = Reply(kind="NOTICE"), notice
        question = session.pending_question
        return SessionView(
            session_id=session.id,
            project_id=session.project_id,
            revision=session.revision,
            run_status=session.run_status,
            offline=self.settings.offline,
            profile=profile_view(profile),
            readiness=evaluate_readiness(profile),
            pending_turn=pending_view(session),
            pending_question=QuestionView(**question.model_dump()) if question else None,
            last_reviewed_version=session.last_reviewed_version,
            initial_search_query=initial_search_query(profile),
            suggested_title=session.suggested_title,
            reply=reply,
            display_text=text,
        )

    def create(self, project_id, request):
        self.reject_secrets(request.original_idea)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        try:
            with FileLock(self.data_dir / "creation.lock", timeout=2):
                store = SqliteSessionStore(self.data_dir)
                try:
                    if not store.directory(request.session_id).exists():
                        store.create(
                            request.original_idea,
                            session_id=request.session_id,
                            project_id=project_id,
                            initial_version=request.initial_version,
                        )
                finally:
                    store.close()
        except Timeout:
            raise ApiProblem(409, "SESSION_BUSY", "Đang tạo phiên; hãy thử lại.") from None
        except (sqlite3.Error, OSError):
            raise ApiProblem(503, "STORAGE_UNAVAILABLE", "Không tạo được phiên.") from None
        with self.locked(project_id, request.session_id) as (store, session):
            first = store.list_profiles(session.id, limit=1)[0]
            if (
                session.original_idea != request.original_idea
                or first.version != request.initial_version
            ):
                raise ApiProblem(409, "SESSION_ID_REUSED", "Session ID đã dùng cho đầu vào khác.")
            return self.view(store, session)

    @staticmethod
    def require_revision(session, expected_revision):
        if session.revision != expected_revision:
            raise ApiProblem(409, "REVISION_CONFLICT", "Phiên đã thay đổi; hãy tải lại.", session)

    def execute(self, store, session, operation, *, model=False, on_event=None):
        async def invoke():
            llm = None
            if model:
                if self.llm_factory:
                    llm = self.llm_factory(self.settings)
                elif self.settings.offline:
                    llm = OfflineLlmClient()
                else:
                    if self.settings.api_key is None:
                        raise ApiProblem(503, "LLM_NOT_CONFIGURED", "Chưa cấu hình dịch vụ LLM.")
                    from .llm import GatewayLlmClient

                    llm = GatewayLlmClient(
                        self.settings,
                        http_client=self.http_client,
                        http_async_client=self.http_async_client,
                        event_loop=self.llm_loop,
                        on_event=on_event,
                    )
            service = ClarificationService(
                build_graph(llm, store, self.settings, on_event), store, self.settings
            )
            try:
                return await operation(service, session)
            finally:
                if llm is not None and hasattr(llm, "aclose"):
                    await llm.aclose()

        try:
            return asyncio.run(invoke())
        except ApiProblem:
            raise
        except GraphRecursionError:
            current = store.load(session.id)
            current = store.mark_paused(current, expected_revision=current.revision, error="GRAPH_RECURSION_LIMIT")
            raise ApiProblem(
                502, "GRAPH_RECURSION_LIMIT", "Lượt làm rõ đã chạm giới hạn xử lý; dùng retry hoặc cancel.", current,
            ) from None
        except TimeoutError:
            raise ApiProblem(
                504,
                "LLM_TIMEOUT",
                "LLM hết thời gian; dùng retry hoặc cancel.",
                store.load(session.id),
            ) from None
        except (ConnectionError, OSError):
            raise ApiProblem(
                502 if model else 503,
                "UPSTREAM_UNAVAILABLE" if model else "STORAGE_UNAVAILABLE",
                "Dịch vụ chưa xử lý được yêu cầu.",
                store.load(session.id),
            ) from None
        except ValueError as error:
            # Provider errors can include sensitive bodies. Only local validation is displayed.
            message = (
                "LLM chưa xử lý được yêu cầu; dùng retry hoặc cancel." if model else str(error)
            )
            raise ApiProblem(
                502 if model else 400,
                "LLM_ERROR" if model else "INVALID_ACTION",
                message,
                store.load(session.id),
            ) from None

    def turn(self, project_id, session_id, request, on_event=None):
        self.reject_secrets(request.text)
        with self.locked(project_id, session_id) as (store, session):
            existing = store.get_turn(request.client_turn_id)
            if existing:
                digest = hashlib.sha256(request.text.encode()).hexdigest()
                if (
                    existing["kind"] != "LLM"
                    or existing["input_hash"] != digest
                    or existing["status"] == "CANCELLED"
                ):
                    raise ApiProblem(409, "TURN_ID_REUSED", "Turn ID không khớp đầu vào.", session)
                replay = store.completed_result(session, request.client_turn_id)
                if replay:
                    return self.view(store, replay.session)
            else:
                self.require_revision(session, request.expected_revision)
            if session.pending_turn:
                raise ApiProblem(
                    409, "TURN_PENDING", "Dùng retry hoặc cancel cho lượt đang chờ.", session
                )

            async def operation(service, current):
                return await service.handle(current, request.client_turn_id, request.text)

            result = self.execute(store, session, operation, model=True, on_event=on_event)
            return self.view(store, result.session, result)

    def retry(self, project_id, session_id, request, on_event=None):
        with self.locked(project_id, session_id) as (store, session):
            existing = store.get_turn(request.client_turn_id)
            if existing and existing["kind"] == "LLM" and existing["status"] == "COMPLETED":
                result = store.completed_result(session, request.client_turn_id)
                return self.view(store, result.session)
            self.require_revision(session, request.expected_revision)
            if (
                not session.pending_turn
                or session.pending_turn.client_turn_id != request.client_turn_id
            ):
                raise ApiProblem(
                    409, "NO_MATCHING_PENDING_TURN", "Không có lượt pending tương ứng.", session
                )

            async def operation(service, current):
                return await service.retry(current)

            result = self.execute(store, session, operation, model=True, on_event=on_event)
            return self.view(store, result.session, result)

    def action(self, project_id, session_id, request: ActionRequest):
        self.reject_secrets(request.model_dump_json())
        arguments = {}
        if request.action == "set":
            value = (
                json.dumps(request.value, ensure_ascii=False)
                if isinstance(request.value, list)
                else request.value
            )
            arguments = {"field": request.field, "value": value}
            raw = f"/set {request.field} {value}"
        elif request.action == "resolve":
            arguments = {"issue_id": str(request.issue_id), "reason": request.reason}
            raw = f"/resolve {request.issue_id} {request.reason} [{request.issue_fingerprint}]"
        else:
            raw = f"/{request.action}" + (
                f" version={request.profile_version}" if request.profile_version else ""
            )
        if len(raw) > 8000:
            raise ApiProblem(422, "ACTION_TOO_LARGE", "Thao tác vượt giới hạn 8000 ký tự.")
        command = LocalCommand(
            command_id=request.command_id, raw_text=raw, name=request.action, arguments=arguments
        )
        with self.locked(project_id, session_id) as (store, session):
            existing = store.get_turn(request.command_id)
            if existing:
                digest = (
                    "CANCEL"
                    if request.action == "cancel"
                    else hashlib.sha256(raw.encode()).hexdigest()
                )
                if existing["kind"] != "LOCAL" or existing["input_hash"] != digest:
                    raise ApiProblem(
                        409, "COMMAND_ID_REUSED", "Command ID không khớp đầu vào.", session
                    )
                return self.view(store, session, notice="Thao tác đã được lưu.")
            self.require_revision(session, request.expected_revision)
            if request.action == "cancel" and not session.pending_turn:
                raise ApiProblem(409, "NO_PENDING_TURN", "Không có lượt cần hủy.", session)
            if session.pending_turn and request.action != "cancel":
                raise ApiProblem(
                    409, "TURN_PENDING", "Dùng retry hoặc cancel cho lượt đang chờ.", session
                )
            if request.action == "skip" and (
                not session.pending_question or session.pending_question.field in REQUIRED_FIELDS
            ):
                raise ApiProblem(
                    409, "QUESTION_NOT_SKIPPABLE", "Cần làm rõ trường bắt buộc này.", session
                )
            if (
                request.action in {"review", "confirm"}
                and request.profile_version != session.current_profile.version
            ):
                raise ApiProblem(
                    409, "PROFILE_VERSION_CONFLICT", "Hồ sơ đã thay đổi; hãy tải lại.", session
                )

            async def operation(service, current):
                if request.action == "resolve":
                    profile = current.current_profile
                    issue = next(
                        (
                            i
                            for i in profile.profile_data.conflicts
                            + profile.profile_data.scope_issues
                            if i.id == request.issue_id
                        ),
                        None,
                    )
                    if (
                        issue is None
                        or issue_fingerprint(profile, issue.affected_fields)
                        != request.issue_fingerprint
                    ):
                        raise ApiProblem(
                            409, "ISSUE_CHANGED", "Issue đã thay đổi; hãy tải lại.", current
                        )
                    if issue.status == "RESOLVED":
                        raise ApiProblem(
                            409, "ISSUE_ALREADY_RESOLVED", "Issue đã được xử lý.", current
                        )
                    service.displayed_issues[issue.id] = request.issue_fingerprint
                return service.apply_local_command(current, command, profile_version=request.profile_version)

            result = self.execute(store, session, operation)
            if request.action == "skip":
                return self.view(store, result.session, result)
            notices = {"confirm": "Đã xác nhận hồ sơ.", "review": "Đã review phiên bản hiện tại."}
            return self.view(
                store, result.session, notice=notices.get(request.action, "Đã xử lý thao tác.")
            )
