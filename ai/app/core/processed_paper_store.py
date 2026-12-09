"""Store parsed public HTML and PDF sources in PostgreSQL."""

import asyncio
from contextlib import contextmanager
from hashlib import sha256
import json
import logging

import psycopg
from psycopg.types.json import Jsonb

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


@contextmanager
def _connect(dsn):
    with psycopg.connect(dsn, connect_timeout=2) as db:
        db.execute("SET LOCAL statement_timeout = '750ms'")
        yield db


def _read(dsn, source_type, key, ttl):
    with _connect(dsn) as db:
        row = db.execute(
            """SELECT content FROM processed_papers
               WHERE source_type = %s AND source_key = %s AND reusable
                 AND parsed_at > now() - %s * interval '1 second'""",
            (source_type, key, ttl),
        ).fetchone()
    return row[0] if row else None


def _write(dsn, paper, source_type, key, source_url, content, reusable, ttl):
    with _connect(dsn) as db:
        db.execute("""
            INSERT INTO processed_papers
                (paper_key, source_type, source_key, source_url, content, reusable)
            VALUES (%s, %s, %s, %s, %s, %s)
            ON CONFLICT(source_type, source_key) DO UPDATE SET
                paper_key = excluded.paper_key, source_url = excluded.source_url,
                content = excluded.content, parsed_at = excluded.parsed_at, reusable = excluded.reusable
            WHERE excluded.reusable OR NOT processed_papers.reusable
                OR processed_papers.parsed_at <= now() - %s * interval '1 second'
        """, (paper, source_type, key, source_url, Jsonb(content), reusable, ttl))


async def load_source(source_type: str, key: str) -> dict | None:
    dsn, ttl = settings.processed_papers_db_dsn, settings.fulltext_cache_ttl_seconds
    if not dsn or ttl <= 0:
        return None
    try:
        return await asyncio.to_thread(_read, dsn.get_secret_value(), source_type, key, ttl)
    except (OSError, psycopg.Error, ValueError) as error:
        log.warning("Processed-paper lookup skipped (%s)", type(error).__name__)
        return None


async def save_source(paper: str, source_type: str, key: str, source_url: str, content: dict,
                      *, reusable: bool = True) -> None:
    dsn, ttl = settings.processed_papers_db_dsn, settings.fulltext_cache_ttl_seconds
    if not dsn or ttl <= 0:
        return
    try:
        await asyncio.to_thread(_write, dsn.get_secret_value(), paper, source_type, key, source_url, content, reusable, ttl)
    except (OSError, psycopg.Error, ValueError) as error:
        log.warning("Processed-paper write skipped (%s)", type(error).__name__)
