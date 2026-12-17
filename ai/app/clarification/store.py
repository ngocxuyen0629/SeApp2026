"""Incremental SQLite business store. Callers hold the session lock for its lifetime."""

import hashlib
import json
import os
import sqlite3
import tempfile
import time
from contextlib import contextmanager
from functools import wraps
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

from filelock import FileLock

from .models import (
    Analysis,
    Attempt,
    Issue,
    Message,
    PendingDecision,
    PendingTurn,
    Profile,
    Reply,
    Session,
    TurnResult,
    WebSource,
    WebSearchCall,
    now,
)
from .intents import decision_answer, is_regenerate_keywords
from .rendering import decision_question
from .rules import _validate_source, canonical_payload, chat_budget_exhausted, issue_fingerprint, source_ids
from .web_search import meaningful_tokens

SCHEMA = """
CREATE TABLE sessions(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, metadata TEXT NOT NULL,
 current_profile_id TEXT REFERENCES profiles(id), pending_turn_id TEXT REFERENCES turns(id));
CREATE TABLE profiles(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, version INTEGER NOT NULL,
 payload TEXT NOT NULL, UNIQUE(project_id,version));
CREATE TABLE turns(id TEXT PRIMARY KEY, kind TEXT NOT NULL, input_hash TEXT NOT NULL,
 status TEXT NOT NULL, phase TEXT, message_id TEXT REFERENCES messages(id),
 base_profile_id TEXT REFERENCES profiles(id), base_version INTEGER,
 analysis TEXT, candidate TEXT, last_error TEXT, episode INTEGER NOT NULL DEFAULT 0,
 result_profile_id TEXT REFERENCES profiles(id), reply_id TEXT REFERENCES messages(id));
CREATE TABLE messages(id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, role TEXT NOT NULL,
 turn_id TEXT REFERENCES turns(id), payload TEXT NOT NULL);
CREATE TABLE attempts(turn_id TEXT REFERENCES turns(id), episode INTEGER, phase TEXT,
 attempt_no INTEGER, payload TEXT NOT NULL, PRIMARY KEY(turn_id,episode,phase,attempt_no));
CREATE INDEX message_turn ON messages(turn_id);
PRAGMA user_version=1;
"""


class SqliteSessionStore:
    def __init__(self, data_dir: Path):
        self.data_dir = Path(data_dir).resolve()
        self.connection = None
        self.db_path = None
        self.session_id = None
        self.metrics = {"transactions": 0, "rows": 0, "payload_bytes": 0, "seconds": 0.0}

    def directory(self, session_id):
        return self.data_dir / "sessions" / str(UUID(str(session_id)))

    def lock(self, session_id):
        directory = self.directory(session_id)
        if not directory.exists():
            raise ValueError("Session does not exist")
        return FileLock(directory / "session.lock", timeout=2)

    def close(self):
        if self.connection is not None:
            self.connection.close()
            self.connection = None

    def _connect(self, session_id, *, creating=False):
        path = self.directory(session_id) / "session.sqlite3"
        if not creating and not path.is_file():
            raise ValueError("Session does not exist")
        if self.connection is not None and self.db_path == path:
            return
        self._open_connection(path, session_id)

    def _open_connection(self, path, session_id):
        self.close()
        self.db_path, self.session_id = path, UUID(str(session_id))
        self.connection = sqlite3.connect(path, timeout=2, autocommit=True)
        self.connection.row_factory = sqlite3.Row
        self.connection.execute("PRAGMA foreign_keys=ON")
        self.connection.execute("PRAGMA journal_mode=DELETE")
        self.connection.execute("PRAGMA synchronous=EXTRA")

    def _write(self, sql, args=()):
        cursor = self.connection.execute(sql, args)
        self.metrics["rows"] += max(0, cursor.rowcount)
        self.metrics["payload_bytes"] += sum(
            len(v.encode("utf-8")) for v in args if isinstance(v, str)
        )
        return cursor

    @contextmanager
    def _transaction(self):
        self.connection.execute("BEGIN IMMEDIATE")
        try:
            yield
            self.connection.execute("COMMIT")
            self.metrics["transactions"] += 1
        except BaseException:
            # A COMMIT I/O error is ambiguous. Do not retry on this connection.
            if self.connection.in_transaction:
                self.connection.execute("ROLLBACK")
            raise

    def _metadata(self, session):
        return session.model_dump_json(
            exclude={"current_profile", "pending_turn", "recent_messages", "source_messages"}
        )

    def _revision(self, session, expected_revision):
        cursor = self._write(
            "UPDATE sessions SET revision=revision+1 WHERE id=? AND revision=?",
            (str(session.id), expected_revision),
        )
        if cursor.rowcount != 1:
            raise ValueError("Stale session revision; reopen before retry")

    def _save_metadata(self, session):
        self._write(
            "UPDATE sessions SET metadata=?,current_profile_id=?,pending_turn_id=? WHERE id=?",
            (
                self._metadata(session),
                str(session.current_profile.id),
                str(session.pending_turn.client_turn_id) if session.pending_turn else None,
                str(session.id),
            ),
        )

    def create(self, original_idea="", *, session_id=None, project_id=None, initial_version=1):
        profile = Profile(project_id=project_id or uuid4(), version=initial_version)
        session = Session(
            id=session_id or uuid4(), original_idea=original_idea, current_profile=profile
        )
        directory = self.directory(session.id)
        parent = directory.parent.resolve()
        parent.mkdir(parents=True, exist_ok=True)
        if directory.exists():
            raise FileExistsError("Session already exists")
        # Publish only a fully initialized database; failed initialization is retryable.
        with tempfile.TemporaryDirectory(prefix=".creating-", dir=parent) as temporary:
            staging = Path(temporary).resolve()
            if staging.parent != parent or directory.resolve().parent != parent:
                raise ValueError("Invalid session creation directory")
            try:
                self._open_connection(staging / "session.sqlite3", session.id)
                self.connection.executescript(SCHEMA)
                with self._transaction():
                    self._write(
                        "INSERT INTO sessions VALUES(?,0,?,NULL,NULL)",
                        (str(session.id), self._metadata(session)),
                    )
                    self._insert_profile(session.current_profile)
                    self._save_metadata(session)
            finally:
                self.close()
            staging.rename(directory)
        self._connect(session.id)
        return session

    def _insert_profile(self, profile):
        self._write(
            "INSERT INTO profiles VALUES(?,?,?,?)",
            (str(profile.id), str(profile.project_id), profile.version, profile.model_dump_json()),
        )

    def load(self, session_id):
        self.close()
        self._connect(session_id)
        if self.connection.execute("PRAGMA user_version").fetchone()[0] != 1:
            raise ValueError("Unsupported database schema")
        if self.connection.execute("PRAGMA quick_check").fetchone()[0] != "ok":
            raise ValueError("Corrupt database; manual recovery required")
        if self.connection.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Broken database references")
        return self._view()

    def _view(self):
        row = self.connection.execute(
            "SELECT * FROM sessions WHERE id=?", (str(self.session_id),)
        ).fetchone()
        if row is None:
            raise ValueError("Session ID does not match database")
        data = json.loads(row["metadata"])
        data["revision"] = row["revision"]
        data["current_profile"] = Profile.model_validate_json(
            self.connection.execute(
                "SELECT payload FROM profiles WHERE id=?", (row["current_profile_id"],)
            ).fetchone()[0]
        )
        data["recent_messages"] = self.messages(limit=6, active_only=True)
        data["source_messages"] = self.get_messages(source_ids(data["current_profile"]))
        data["pending_turn"] = None
        if row["pending_turn_id"]:
            turn = self.get_turn(row["pending_turn_id"])
            attempts = [
                Attempt.model_validate_json(r[0])
                for r in self.connection.execute(
                    "SELECT payload FROM attempts WHERE turn_id=? "
                    "ORDER BY episode,phase,attempt_no",
                    (turn["id"],),
                )
            ]
            for attempt in attempts:
                if attempt.outcome == "STARTED":
                    attempt.outcome = "UNKNOWN"
            data["pending_turn"] = PendingTurn(
                client_turn_id=turn["id"],
                message_id=turn["message_id"],
                base_profile_id=turn["base_profile_id"],
                base_profile_version=turn["base_version"],
                phase=turn["phase"],
                attempts=attempts,
                last_error=turn["last_error"],
                analysis=Analysis.model_validate_json(turn["analysis"])
                if turn["analysis"]
                else None,
                candidate=Profile.model_validate_json(turn["candidate"])
                if turn["candidate"]
                else None,
            )
            if data["pending_turn"].candidate:
                data["source_messages"] = self.get_messages(
                    source_ids(data["current_profile"]) | source_ids(data["pending_turn"].candidate)
                )
        return Session.model_validate(data)

    def get_turn(self, turn_id):
        row = self.connection.execute("SELECT * FROM turns WHERE id=?", (str(turn_id),)).fetchone()
        return dict(row) if row else None

    def messages(self, *, limit=1000, active_only=False, after_sequence=0):
        sql = (
            "SELECT m.payload FROM messages m LEFT JOIN turns t ON t.id=m.turn_id "
            "WHERE m.sequence>?"
        )
        if active_only:
            sql += " AND (t.status IS NULL OR t.status!='CANCELLED')"
        sql += " ORDER BY m.sequence DESC LIMIT ?"
        return [
            Message.model_validate_json(r[0])
            for r in reversed(self.connection.execute(sql, (after_sequence, limit)).fetchall())
        ]

    def history_before(self, sequence):
        """Read earlier active turns in this session, including pre-compaction databases."""
        rows = self.connection.execute(
            "SELECT m.payload FROM messages m LEFT JOIN turns t ON t.id=m.turn_id "
            "WHERE m.sequence < ? AND (t.status IS NULL OR t.status != 'CANCELLED') "
            "ORDER BY m.sequence", (sequence,),
        )
        return (Message.model_validate_json(row[0]) for row in rows)

    def get_messages(self, ids):
        result = []
        for source_id in set(ids):
            row = self.connection.execute(
                "SELECT m.payload FROM messages m LEFT JOIN turns t ON t.id=m.turn_id "
                "WHERE m.id=? AND (t.status IS NULL OR t.status!='CANCELLED')",
                (str(source_id),),
            ).fetchone()
            if row:
                result.append(Message.model_validate_json(row[0]))
        return result

    def message_page(self, *, after_sequence=0, limit=100):
        return [
            Message.model_validate_json(row[0])
            for row in self.connection.execute(
                "SELECT payload FROM messages WHERE sequence>? ORDER BY sequence LIMIT ?",
                (after_sequence, limit),
            )
        ]

    def next_sequence(self):
        return self.connection.execute(
            "SELECT COALESCE(MAX(sequence),0)+1 FROM messages"
        ).fetchone()[0]

    def _insert_message(self, message, turn_id):
        self._write(
            "INSERT INTO messages VALUES(?,?,?,?,?)",
            (
                str(message.id),
                message.sequence,
                message.role,
                str(turn_id),
                message.model_dump_json(),
            ),
        )

    def list_profiles(self, session_id, after_version=0, limit=100):
        self._connect(session_id)
        return [
            Profile.model_validate_json(r[0])
            for r in self.connection.execute(
                "SELECT payload FROM profiles WHERE version>? ORDER BY version LIMIT ?",
                (after_version, limit),
            )
        ]

    def accept_turn(self, session, turn_id, text, *, expected_revision):
        digest = hashlib.sha256(text.encode()).hexdigest()
        existing = self.get_turn(turn_id)
        if existing:
            if existing["input_hash"] != digest or existing["kind"] != "LLM":
                raise ValueError("Turn ID reused with different input")
            if existing["status"] == "CANCELLED":
                raise ValueError("Cancelled turn cannot be retried")
            return self._view()
        if session.pending_turn or chat_budget_exhausted(session, text):
            raise ValueError("Pending turn or message budget exhausted")
        decision = session.pending_decision
        answer = decision_answer(text)
        reply_to = (
            decision.assistant_message_id
            if decision and answer and answer[1] == decision.profile_version else None
        )
        message = Message(sequence=self.next_sequence(), role="USER", text=text, reply_to=reply_to)
        updated = session.model_copy(deep=True)
        updated.pending_turn = PendingTurn(
            client_turn_id=turn_id,
            message_id=message.id,
            base_profile_id=session.current_profile.id,
            base_profile_version=session.current_profile.version,
        )
        if not is_regenerate_keywords(text):
            updated.user_message_count += 1
        if not updated.original_idea:
            updated.original_idea = text
        updated.run_status = "PROCESSING"
        with self._transaction():
            self._revision(session, expected_revision)
            self._write(
                "INSERT INTO turns(id,kind,input_hash,status,phase,base_profile_id,base_version) "
                "VALUES(?,'LLM',?,'PENDING','ANALYZE',?,?)",
                (
                    str(turn_id),
                    digest,
                    str(session.current_profile.id),
                    session.current_profile.version,
                ),
            )
            self._insert_message(message, turn_id)
            self._write("UPDATE turns SET message_id=? WHERE id=?", (str(message.id), str(turn_id)))
            self._save_metadata(updated)
        return self._view()

    def record_attempt(self, session, attempt, *, expected_revision, previous=None):
        with self._transaction():
            self._revision(session, expected_revision)
            if previous:
                self._outcome(session, previous)
            self._write(
                "INSERT INTO attempts VALUES(?,?,?,?,?)",
                (
                    str(session.pending_turn.client_turn_id),
                    attempt.episode,
                    attempt.logical_call,
                    attempt.attempt,
                    attempt.model_dump_json(),
                ),
            )
        return self._view()

    def _outcome(self, session, attempt):
        self._write(
            "UPDATE attempts SET payload=? WHERE turn_id=? "
            "AND episode=? AND phase=? AND attempt_no=?",
            (
                attempt.model_dump_json(),
                str(session.pending_turn.client_turn_id),
                attempt.episode,
                attempt.logical_call,
                attempt.attempt,
            ),
        )

    def save_candidate(self, session, candidate, analysis, *, expected_revision, outcome=None):
        self.validate_profile(candidate)
        candidate = Profile.model_validate_json(candidate.model_dump_json())
        analysis = Analysis.model_validate_json(analysis.model_dump_json())
        with self._transaction():
            self._revision(session, expected_revision)
            updates = {}
            if session.reply_language is None and analysis.reply_language is not None:
                updates["reply_language"] = analysis.reply_language
            if session.suggested_title is None and analysis.suggested_title is not None:
                updates["suggested_title"] = analysis.suggested_title
            if updates:
                self._save_metadata(session.model_copy(update=updates))
            if outcome:
                self._outcome(session, outcome)
            self._write(
                "UPDATE turns SET candidate=?,analysis=?,phase='COMPOSE',last_error=NULL "
                "WHERE id=? AND status='PENDING'",
                (
                    candidate.model_dump_json(),
                    analysis.model_dump_json(),
                    str(session.pending_turn.client_turn_id),
                ),
            )
        return self._view()

    def legacy_web_lookup(self, session):
        if not self.connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='web_lookups'"
        ).fetchone():
            return None
        row = self.connection.execute(
            "SELECT status,sources FROM web_lookups WHERE turn_id=?", (str(session.pending_turn.client_turn_id),),
        ).fetchone()
        if not row:
            return None
        status = "interrupted" if row["status"] == "started" else row["status"]
        return status, [WebSource.model_validate(source) for source in json.loads(row["sources"] or "[]")]

    def reserve_web_call(self, session, call: WebSearchCall):
        with self._transaction():
            self.connection.execute(
                "CREATE TABLE IF NOT EXISTS web_tool_calls("
                "turn_id TEXT NOT NULL REFERENCES turns(id), call_id TEXT NOT NULL, "
                "lookup TEXT NOT NULL, status TEXT NOT NULL, sources TEXT, elapsed_ms REAL, "
                "PRIMARY KEY(turn_id,call_id))"
            )
            return bool(self._write(
                "INSERT INTO web_tool_calls(turn_id,call_id,lookup,status) VALUES(?,?,?,'started') "
                "ON CONFLICT(turn_id,call_id) DO NOTHING",
                (str(session.pending_turn.client_turn_id), call.id, call.lookup.model_dump_json()),
            ).rowcount)

    def finish_web_call(self, session, call_id, sources, *, status, elapsed_ms):
        with self._transaction():
            self._write(
                "UPDATE web_tool_calls SET status=?,sources=?,elapsed_ms=? "
                "WHERE turn_id=? AND call_id=? AND status='started'",
                (status, json.dumps([source.model_dump() for source in sources], ensure_ascii=False),
                 elapsed_ms, str(session.pending_turn.client_turn_id), call_id),
            )

    def web_call_history(self, session):
        if not self.connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='web_tool_calls'"
        ).fetchone():
            return []
        return [
            (row["call_id"], json.loads(row["lookup"]),
             "interrupted" if row["status"] == "started" else row["status"],
             [WebSource.model_validate(source) for source in json.loads(row["sources"] or "[]")])
            for row in self.connection.execute(
                "SELECT * FROM web_tool_calls WHERE turn_id=? ORDER BY rowid",
                (str(session.pending_turn.client_turn_id),),
            )
        ]

    def topic_grounding(self, session):
        if not self.connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='topic_groundings'"
        ).fetchone():
            return None
        row = self.connection.execute(
            "SELECT status, sources FROM topic_groundings WHERE turn_id=?",
            (str(session.pending_turn.client_turn_id),),
        ).fetchone()
        if not row:
            return None
        return row["status"], [WebSource.model_validate(source) for source in json.loads(row["sources"] or "[]")]

    def save_topic_grounding(self, session, query: str, status: str, sources: list[WebSource], elapsed_ms: float) -> None:
        with self._transaction():
            self.connection.execute(
                "CREATE TABLE IF NOT EXISTS topic_groundings("
                "turn_id TEXT PRIMARY KEY REFERENCES turns(id), "
                "query TEXT NOT NULL, status TEXT NOT NULL, sources TEXT NOT NULL, elapsed_ms REAL)"
            )
            self._write(
                "INSERT INTO topic_groundings(turn_id, query, status, sources, elapsed_ms) "
                "VALUES(?, ?, ?, ?, ?) ON CONFLICT(turn_id) DO NOTHING",
                (
                    str(session.pending_turn.client_turn_id),
                    query,
                    status,
                    json.dumps([source.model_dump() for source in sources], ensure_ascii=False),
                    elapsed_ms,
                ),
            )

    def topic_grounding_count(self) -> int:
        if not self.connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='topic_groundings'"
        ).fetchone():
            return 0
        row = self.connection.execute("SELECT COUNT(*) FROM topic_groundings WHERE status='found'").fetchone()
        return int(row[0]) if row else 0

    def recent_web_sources(self, *, limit: int = 3, query_hint: str | None = None) -> list[WebSource]:
        rows: list[tuple[int, int, str]] = []
        for table in ("web_tool_calls", "topic_groundings"):
            if not self.connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
            ).fetchone():
                continue
            for row in self.connection.execute(
                f"SELECT t.rowid AS turn_order, w.rowid AS row_order, w.sources "
                f"FROM {table} w JOIN turns t ON t.id = w.turn_id "
                f"WHERE w.status = 'found' ORDER BY t.rowid DESC, w.rowid DESC LIMIT 5"
            ):
                rows.append((row["turn_order"], row["row_order"], row["sources"]))
        rows.sort(key=lambda item: (item[0], item[1]), reverse=True)
        hint_tokens = {token.casefold() for token in meaningful_tokens(query_hint)} if query_hint else set()
        selected: list[WebSource] = []
        seen_urls: set[str] = set()
        for _, _, raw_sources in rows:
            for raw in json.loads(raw_sources or "[]"):
                source = WebSource.model_validate(raw)
                if source.url in seen_urls:
                    continue
                seen_urls.add(source.url)
                if hint_tokens:
                    source_tokens = {
                        token.casefold() for token in meaningful_tokens(f"{source.title} {source.snippet}")
                    }
                    if not (hint_tokens & source_tokens):
                        continue
                selected.append(source)
                if len(selected) >= limit:
                    return selected
        return selected

    def validate_profile(self, profile, extra_messages=()):
        sources = {m.id: m for m in self.get_messages(source_ids(profile)) + list(extra_messages)}
        for value in profile.profile_data.fields.__dict__.values():
            for field in value if isinstance(value, list) else [value]:
                _validate_source(field, sources)
        for issue in profile.profile_data.conflicts + profile.profile_data.scope_issues:
            proposal = issue.proposed_value
            for value in proposal if isinstance(proposal, list) else ([proposal] if proposal else []):
                _validate_source(value, sources)
            for source_id in issue.evidence_source_ids + issue.resolution_source_ids:
                if source_id not in sources or sources[source_id].role != "USER":
                    raise ValueError("Invalid issue provenance")

    def _snapshot(self, session, candidate):
        candidate = Profile.model_validate_json(candidate.model_dump_json())
        if (
            candidate.id != session.current_profile.id
            or candidate.version != session.current_profile.version
            or candidate.project_id != session.project_id
        ):
            raise ValueError("Candidate does not match base profile")
        if (
            candidate.profile_data.keyword_state == "CURRENT"
            and candidate.profile_data.keyword_version != candidate.version
        ):
            candidate.profile_data.keyword_state = "STALE"
        if (
            canonical_payload(candidate) == canonical_payload(session.current_profile)
            and candidate.profile_data.keyword_version == session.current_profile.profile_data.keyword_version
        ):
            return session.current_profile
        candidate.id = uuid4()
        candidate.version += 1
        candidate.created_at = candidate.updated_at = now()
        if candidate.profile_data.keyword_state == "CURRENT":
            candidate.profile_data.keyword_version = candidate.version
        self._insert_profile(candidate)
        return candidate

    def completed_result(self, session, turn_id):
        row = self.get_turn(turn_id)
        if row and row["status"] == "COMPLETED":
            reply = self.get_messages([row["reply_id"]])[0]
            return TurnResult(session=self._view(), display_text=reply.text, reply=reply.reply, steps=reply.steps)
        return None

    def commit_turn(
        self,
        session,
        candidate,
        reply,
        next_question,
        *,
        expected_revision,
        outcome=None,
        reply_data: Reply | None = None,
        decision: Issue | Literal["CONFIRM"] | None = None,
        preserve_decision: bool = False,
        steps: list[str] | None = None,
    ):
        turn_id = session.pending_turn.client_turn_id
        existing = self.completed_result(session, turn_id)
        if existing:
            return existing
        self.validate_profile(candidate)
        if len(reply.encode()) > 32768:
            raise ValueError("Reply exceeds 32 KiB")
        updated = session.model_copy(deep=True)
        with self._transaction():
            self._revision(session, expected_revision)
            if outcome:
                self._outcome(session, outcome)
            updated.current_profile = self._snapshot(session, candidate)
            if next_question and (
                not session.pending_question
                or next_question.question_id != session.pending_question.question_id
            ):
                updated.question_count += 1
                updated.asked_questions.append(next_question)
            updated.pending_question = next_question
            if updated.current_profile.id != session.current_profile.id:
                updated.last_reviewed_version = None
            if not preserve_decision or updated.current_profile.id != session.current_profile.id:
                updated.pending_decision = None
            if decision:
                prompt = decision_question(
                    updated.current_profile.version, decision, language=updated.reply_language
                )
                if not reply.strip():
                    reply = prompt
                elif reply.endswith("\n"):
                    reply += prompt
                else:
                    reply += "\n\n" + prompt
                if len(reply.encode()) > 32768:
                    raise ValueError("Reply exceeds 32 KiB")
            message = Message(
                sequence=self.next_sequence(),
                role="ASSISTANT",
                text=reply,
                related_profile_id=updated.current_profile.id,
                reply=reply_data,
                steps=list(steps or [])[:20],
            )
            if decision:
                issue = decision if isinstance(decision, Issue) else None
                updated.pending_decision = PendingDecision(
                    profile_version=updated.current_profile.version,
                    assistant_message_id=message.id,
                    issue_id=issue.id if issue else None,
                    issue_fingerprint=issue_fingerprint(updated.current_profile, issue.affected_fields)
                    if issue else None,
                )
                if issue is None:
                    updated.last_reviewed_version = updated.current_profile.version
            self._insert_message(message, turn_id)
            self._write(
                "UPDATE turns SET status='COMPLETED',candidate=NULL,analysis=NULL,last_error=NULL,"
                "result_profile_id=?,reply_id=? WHERE id=?",
                (str(updated.current_profile.id), str(message.id), str(turn_id)),
            )
            updated.pending_turn = None
            updated.run_status = "WAITING_USER"
            self._save_metadata(updated)
        return TurnResult(session=self._view(), display_text=reply, reply=reply_data, steps=message.steps)

    def cancel_turn(self, session, command_id, *, expected_revision):
        previous = self.get_turn(command_id)
        if previous:
            if previous["kind"] != "LOCAL" or previous["input_hash"] != "CANCEL":
                raise ValueError("Command ID reused")
            return self._view()
        if not session.pending_turn:
            return session
        updated = session.model_copy(deep=True)
        with self._transaction():
            self._revision(session, expected_revision)
            self._write(
                "INSERT INTO turns(id,kind,input_hash,status) "
                "VALUES(?,'LOCAL','CANCEL','COMPLETED')",
                (str(command_id),),
            )
            self._write(
                "UPDATE turns SET status='CANCELLED',candidate=NULL,analysis=NULL "
                "WHERE id=? AND status='PENDING'",
                (str(session.pending_turn.client_turn_id),),
            )
            updated.pending_turn = None
            updated.run_status = "WAITING_USER"
            self._save_metadata(updated)
        return self._view()

    def mark_paused(self, session, *, expected_revision, error=None):
        updated = session.model_copy(deep=True)
        updated.run_status = "FAILED" if error else "PAUSED"
        with self._transaction():
            self._revision(session, expected_revision)
            self._save_metadata(updated)
            if error and session.pending_turn:
                self._write(
                    "UPDATE turns SET last_error=? WHERE id=?",
                    (error, str(session.pending_turn.client_turn_id)),
                )
        return self._view()

    def restart_episode(self, session, *, expected_revision):
        with self._transaction():
            self._revision(session, expected_revision)
            self._write(
                "UPDATE turns SET episode=episode+1,last_error=NULL "
                "WHERE id=? AND status='PENDING'",
                (str(session.pending_turn.client_turn_id),),
            )
        return self._view()

    def fail_attempt(self, session, outcome, error, *, expected_revision):
        with self._transaction():
            self._revision(session, expected_revision)
            self._outcome(session, outcome)
            self._write(
                "UPDATE turns SET last_error=? WHERE id=?",
                (error, str(session.pending_turn.client_turn_id)),
            )
        return self._view()

    def apply_local_command(
        self,
        session,
        command,
        candidate,
        *,
        expected_revision,
        message=None,
        reviewed=False,
        next_question=None,
        reply_text=None,
        reply_data: Reply | None = None,
    ):
        digest = hashlib.sha256(command.raw_text.encode()).hexdigest()
        existing = self.get_turn(command.command_id)
        if existing:
            if existing["input_hash"] != digest or existing["kind"] != "LOCAL":
                raise ValueError("Command ID reused with different input")
            return self._view()
        if session.pending_turn:
            raise ValueError("Use /retry or /cancel before editing")
        self.validate_profile(candidate, [message] if message else [])
        updated = session.model_copy(deep=True)
        with self._transaction():
            self._revision(session, expected_revision)
            self._write(
                "INSERT INTO turns(id,kind,input_hash,status) VALUES(?,'LOCAL',?,'COMPLETED')",
                (str(command.command_id), digest),
            )
            if message:
                self._insert_message(message, command.command_id)
            updated.current_profile = self._snapshot(session, candidate)
            if updated.current_profile.id != session.current_profile.id:
                updated.last_reviewed_version = None
                updated.pending_decision = None
            if reviewed:
                updated.last_reviewed_version = updated.current_profile.version
            if command.name in {"skip", "resolve"}:
                updated.pending_question = next_question
            if next_question and (
                not session.pending_question
                or next_question.question_id != session.pending_question.question_id
            ):
                updated.question_count += 1
                updated.asked_questions.append(next_question)
                updated.pending_question = next_question
            self._write(
                "UPDATE turns SET result_profile_id=? WHERE id=?",
                (str(updated.current_profile.id), str(command.command_id)),
            )
            if reply_text is not None:
                self._insert_message(
                    Message(
                        sequence=self.next_sequence(),
                        role="ASSISTANT",
                        text=reply_text,
                        related_profile_id=updated.current_profile.id,
                        reply=reply_data,
                    ),
                    command.command_id,
                )
            self._save_metadata(updated)
        return self._view()

    def export_profile(self, session_id, payload):
        directory = self.directory(session_id)
        target = directory / "problem-profile.json"
        descriptor, name = tempfile.mkstemp(dir=directory, suffix=".tmp")
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
                json.dump(payload, stream, ensure_ascii=False, indent=2)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, target)
        finally:
            Path(name).unlink(missing_ok=True)
        return target


def _timed(method):
    @wraps(method)
    def wrapped(self, *args, **kwargs):
        depth = getattr(self, "_timing_depth", 0)
        self._timing_depth = depth + 1
        started = time.perf_counter()
        try:
            return method(self, *args, **kwargs)
        finally:
            self._timing_depth -= 1
            if depth == 0:
                self.metrics["seconds"] += time.perf_counter() - started

    return wrapped


for _name in (
    "create",
    "load",
    "get_turn",
    "get_messages",
    "messages",
    "list_profiles",
    "accept_turn",
    "record_attempt",
    "save_candidate",
    "commit_turn",
    "cancel_turn",
    "apply_local_command",
    "mark_paused",
    "restart_episode",
    "fail_attempt",
):
    setattr(SqliteSessionStore, _name, _timed(getattr(SqliteSessionStore, _name)))
