"""Durable, input-scoped LangGraph continuation for internal workflow streams."""
import asyncio
import json
from contextlib import contextmanager
from contextvars import ContextVar
from hashlib import sha256
from pathlib import Path
from time import time
from uuid import UUID

import aiosqlite
from filelock import AsyncFileLock, FileLock, Timeout
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from pydantic import BaseModel

from .config import settings

_run: ContextVar[UUID | None] = ContextVar("checkpoint_run", default=None)
_RETENTION = 24 * 60 * 60


@contextmanager
def checkpoint_run(run_id: UUID | None):
    token = _run.set(run_id)
    try:
        yield
    finally:
        _run.reset(token)


def _lock(database: Path) -> Path:
    # Fixed lock buckets keep the number of lock files bounded.
    return database.parent / f"{database.stem[:2]}.lock"


def _prune(directory: Path):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    cutoff = time() - _RETENTION
    for database in directory.glob("*.sqlite"):
        try:
            if database.stat().st_mtime >= cutoff:
                continue
            with FileLock(_lock(database), timeout=0, mode=0o600):
                if database.stat().st_mtime < cutoff:
                    for suffix in ("", "-wal", "-shm"):
                        database.with_name(database.name + suffix).unlink(missing_ok=True)
        except (FileNotFoundError, Timeout):
            continue


async def invoke_workflow(graph, version, request, initial, *, config=None, context=None,
                          checkpoint_types=(), discard_on_error=None):
    directory = settings.workflow_checkpoint_dir
    run_id = _run.get()
    if directory is None or run_id is None:
        return await graph.compile().ainvoke(initial, config, context=context)

    payload = request.model_dump(mode="json") if isinstance(request, BaseModel) else request
    encoded = json.dumps([version, str(run_id), payload], sort_keys=True, separators=(",", ":"))
    thread_id = sha256(encoded.encode()).hexdigest()
    config = {**(config or {}), "configurable": {"thread_id": thread_id}}
    await asyncio.to_thread(_prune, directory)
    database = directory / f"{thread_id}.sqlite"
    async with AsyncFileLock(_lock(database), mode=0o600):
        database.touch(mode=0o600)
        models = [type(value) for value in initial.values() if isinstance(value, BaseModel)]
        serde = JsonPlusSerializer(allowed_msgpack_modules=None).with_msgpack_allowlist([*models, *checkpoint_types])
        async with aiosqlite.connect(database) as connection:
            saver = AsyncSqliteSaver(connection, serde=serde)
            compiled = graph.compile(checkpointer=saver)
            saved = await compiled.aget_state(config)
            if saved.values and not saved.next:
                return saved.values
            try:
                return await compiled.ainvoke(None if saved.next else initial, config,
                                              context=context, durability="sync")
            except Exception as error:
                if discard_on_error and discard_on_error(error):
                    # Retrying a guard against the same invalid output can never succeed.
                    await saver.adelete_thread(thread_id)
                raise
