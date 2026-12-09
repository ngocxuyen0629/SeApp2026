"""Store parsed public HTML and PDF sources in the existing SQLite database."""

import asyncio
from contextlib import closing
from hashlib import sha256
import json
import logging
import sqlite3
from time import time

from .config import settings
from .paper_identity import arxiv_id, normalize_doi

log = logging.getLogger(__name__)


def source_key(*parts: str) -> str:
    return sha256(json.dumps(parts).encode()).hexdigest()


def paper_key(doi: str | None, source_url: str | None) -> str:
    doi = normalize_doi(doi)
    if doi and not doi.startswith("10.48550/arxiv."):
        return f"doi:{doi}"
    if identifier := arxiv_id(source_url) or arxiv_id(doi):
        return f"arxiv:{identifier}"
    return f"url:{source_key(source_url or '')}"


def _read(path, source_type, key, ttl):
    with closing(sqlite3.connect(path, timeout=0.25)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name = 'processed_papers'").fetchone():
            return None
        row = db.execute(
            """SELECT content FROM processed_papers
               WHERE source_type = ? AND source_key = ? AND reusable = 1 AND parsed_at > ?""",
            (source_type, key, time() - ttl),
        ).fetchone()
    return json.loads(row[0]) if row else None


def _write(path, paper, source_type, key, source_url, content, reusable):
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=0.25)) as db, db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS processed_papers (
                paper_key TEXT NOT NULL,
                source_type TEXT NOT NULL CHECK (source_type IN ('html', 'pdf')),
                source_key TEXT NOT NULL,
                source_url TEXT NOT NULL,
                content TEXT NOT NULL,
                parsed_at REAL NOT NULL,
                reusable INTEGER NOT NULL,
                PRIMARY KEY (source_type, source_key)
            )
        """)
        db.execute("CREATE INDEX IF NOT EXISTS processed_papers_by_paper ON processed_papers(paper_key)")
        db.execute("""
            INSERT INTO processed_papers VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(source_type, source_key) DO UPDATE SET
                paper_key = excluded.paper_key, source_url = excluded.source_url,
                content = excluded.content, parsed_at = excluded.parsed_at, reusable = excluded.reusable
            WHERE excluded.reusable OR NOT processed_papers.reusable OR processed_papers.parsed_at <= ?
        """, (paper, source_type, key, source_url, json.dumps(content, ensure_ascii=False), time(), reusable,
              time() - settings.fulltext_cache_ttl_seconds))


async def load_source(source_type: str, key: str) -> dict | None:
    path, ttl = settings.fulltext_cache_path, settings.fulltext_cache_ttl_seconds
    if path is None or ttl <= 0 or not path.is_file():
        return None
    try:
        return await asyncio.to_thread(_read, path, source_type, key, ttl)
    except (OSError, sqlite3.Error, ValueError) as error:
        log.warning("Processed-paper lookup skipped (%s)", type(error).__name__)
        return None


async def save_source(paper: str, source_type: str, key: str, source_url: str, content: dict,
                      *, reusable: bool = True) -> None:
    path = settings.fulltext_cache_path
    if path is None or settings.fulltext_cache_ttl_seconds <= 0:
        return
    try:
        await asyncio.to_thread(_write, path, paper, source_type, key, source_url, content, reusable)
    except (OSError, sqlite3.Error, ValueError) as error:
        log.warning("Processed-paper write skipped (%s)", type(error).__name__)
