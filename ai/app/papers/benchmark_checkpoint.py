"""Short-lived checkpoints for internal benchmark search requests."""

import asyncio
from contextlib import asynccontextmanager
from time import time

from filelock import AsyncFileLock, FileLock, Timeout
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver


_RETENTION_SECONDS = 24 * 60 * 60


def _lock(database):
    # Reuse lock files on platforms that keep the inode after release.
    prefix = database.stem.removeprefix('m3-v1-')[:3]
    return database.parent / f'm3-lock-{prefix}'


def _prune(directory):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    before = time() - _RETENTION_SECONDS
    for database in directory.glob('m3-v1-*.sqlite'):
        try:
            if database.stat().st_mtime >= before:
                continue
            with FileLock(_lock(database), timeout=0, mode=0o600):
                if database.stat().st_mtime < before:
                    database.unlink()
                    for extension in ('-wal', '-shm'):
                        database.with_name(database.name + extension).unlink(missing_ok=True)
        except (OSError, Timeout):
            # Another request may be using or removing this expired checkpoint.
            continue


@asynccontextmanager
async def checkpoint(directory, fingerprint):
    if directory is None:
        yield InMemorySaver()
        return

    await asyncio.to_thread(_prune, directory)
    database = directory / f'm3-v1-{fingerprint}.sqlite'
    async with AsyncFileLock(_lock(database), mode=0o600):
        database.touch(mode=0o600)
        async with AsyncSqliteSaver.from_conn_string(str(database)) as saver:
            yield saver
