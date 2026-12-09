"""Best-effort SQLite cache of parsed public papers."""

import asyncio
from collections import defaultdict
from contextlib import closing
from dataclasses import dataclass
import json
import logging
import re
import sqlite3
from time import time
from urllib.parse import unquote, urlsplit, urlunsplit

from .config import settings
from .paper_identity import arxiv_id

log = logging.getLogger(__name__)
_DOI = re.compile(r"10\.\d{4,9}/\S+", re.I)
_SCHOLAR_ID = re.compile(r"[a-f0-9]{40}", re.I)
_MAX_DOCUMENT_BYTES = 2 * 1024 * 1024
_MAX_DOCUMENTS = 256
_MAX_TABLE_CHARS = 20_000


@dataclass(frozen=True)
class CachedDocument:
    source_url: str
    source_kind: str
    fetched_at: float
    text: str
    tables: list[dict]

    def analysis_text(self) -> str:
        # Put the split-aware rows before the prose so long-paper truncation keeps them.
        captions = defaultdict(set)
        for table in self.tables:
            grid = tuple(tuple(row) for row in table.get("rows", []))
            captions[grid].add((table["caption"], table.get("scope", "")))
        groups = []
        budget = min(_MAX_TABLE_CHARS, settings.chunk_chars * settings.max_chunks // 4)
        for table in self.tables:
            rows = table.get("rows", [])
            if len(rows) < 2 or not all(len(row) == len(rows[0]) for row in rows):
                continue
            # Positioned PDF extraction can assign the same grid to two nearby captions.
            if len(captions[tuple(tuple(row) for row in rows)]) > 1:
                continue
            label = table["caption"]
            if table.get("page") is not None:
                label += f" (page {table['page']})"
            headings = [label]
            if scope := table.get("scope"):
                headings.append(scope)
            body = "\n".join([*headings, *(" | ".join(row) for row in rows)])
            if len(body) <= budget:
                groups.append(body)
                budget -= len(body) + 2
        return "\n\n".join([*groups, self.text]).strip()


def _doi(value: str | None) -> str | None:
    value = (value or "").strip()
    if re.match(r"^https?://(?:dx\.)?doi\.org/", value, re.I):
        value = urlsplit(value).path.lstrip("/")
    cleaned = unquote(re.sub(r"^doi:\s*", "", value, flags=re.I))
    return cleaned.casefold() if _DOI.fullmatch(cleaned) else None


def _arxiv_parts(identifier: str | None) -> tuple[str | None, int]:
    if not identifier:
        return None, 0
    base, sep, version = identifier.lower().rpartition("v")
    return (base, int(version)) if sep and version.isdecimal() else (identifier.lower(), 0)


def _scholar_id(url: str | None) -> str | None:
    try:
        parts = urlsplit(url or "")
    except ValueError:
        return None
    identifier = parts.path.rstrip("/").rsplit("/", 1)[-1]
    if parts.hostname in {"semanticscholar.org", "www.semanticscholar.org"} and parts.path.startswith("/paper/"):
        return identifier.casefold() if _SCHOLAR_ID.fullmatch(identifier) else None
    return None


def _connect(path):
    return sqlite3.connect(path, timeout=0.25)


def _store(path, ttl, source_url, requested_url, source_kind, doi, scholar_id, text, tables):
    now = time()
    serialized = json.dumps(tables, ensure_ascii=False)
    text_bytes = len(text.encode())
    if text_bytes + len(serialized.encode()) > _MAX_DOCUMENT_BYTES:
        return
    base, revision = _arxiv_parts(arxiv_id(source_url))
    explicit_pdf = source_kind == "comparison_pdf" and any(
        urlsplit(url or "").path.lower().endswith(".pdf") for url in (source_url, requested_url)
    )
    if not (doi or base or scholar_id or explicit_pdf):
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(_connect(path)) as db, db:
        db.execute(
            """CREATE TABLE IF NOT EXISTS documents (
                source_url TEXT PRIMARY KEY, requested_url TEXT, source_kind TEXT NOT NULL, fetched_at REAL NOT NULL,
                doi TEXT, arxiv_id TEXT, arxiv_revision INTEGER NOT NULL, scholar_id TEXT,
                text TEXT NOT NULL, tables TEXT NOT NULL
            )"""
        )
        # Separate benchmark comparisons can find different tables in the same source.
        db.execute("BEGIN IMMEDIATE")
        previous = db.execute(
            "SELECT tables FROM documents WHERE source_url = ? AND text = ?", (source_url, text),
        ).fetchone()
        if previous:
            known = json.loads(previous[0])
            merged = json.dumps([*known, *(table for table in tables if table not in known)], ensure_ascii=False)
            serialized = merged if text_bytes + len(merged.encode()) <= _MAX_DOCUMENT_BYTES else previous[0]
        db.execute(
            """INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(source_url) DO UPDATE SET
                 source_kind = excluded.source_kind, fetched_at = excluded.fetched_at,
                 requested_url = coalesce(excluded.requested_url,
                                          CASE WHEN documents.text = excluded.text THEN documents.requested_url END),
                 doi = coalesce(excluded.doi, CASE WHEN documents.text = excluded.text THEN documents.doi END),
                 scholar_id = coalesce(excluded.scholar_id,
                                      CASE WHEN documents.text = excluded.text THEN documents.scholar_id END),
                 text = excluded.text, tables = excluded.tables""",
            (source_url, requested_url, source_kind, now, doi, base, revision, scholar_id, text, serialized),
        )
        db.execute("DELETE FROM documents WHERE fetched_at <= ?", (now - ttl,))
        db.execute(
            """DELETE FROM documents WHERE source_url IN
               (SELECT source_url FROM documents ORDER BY fetched_at DESC, source_url LIMIT -1 OFFSET ?)""",
            (_MAX_DOCUMENTS,),
        )


def _lookup(path, ttl, doi, source_url):
    doi = _doi(doi) or _doi(source_url)
    url_base, url_revision = _arxiv_parts(arxiv_id(source_url))
    doi_base, doi_revision = _arxiv_parts(arxiv_id(doi))
    if url_base and doi_base and (url_base != doi_base or (url_revision and doi_revision and url_revision != doi_revision)):
        return None
    base, revision = url_base or doi_base, url_revision or doi_revision
    parts = urlsplit(source_url or "")
    order = "(arxiv_id IS NULL) DESC, arxiv_revision DESC, fetched_at DESC"
    if not url_base and parts.path.lower().endswith(".pdf"):
        # An explicit PDF takes priority over DOI resolution in the normal downloader.
        url = urlunsplit(parts._replace(fragment=""))
        clause, arguments = "(source_url = ? OR requested_url = ?)", (url, url)
        order = "fetched_at DESC"
    elif base:
        clause = "arxiv_id = ?" if not revision else "arxiv_id = ? AND arxiv_revision = ?"
        arguments = (base, revision) if revision else (base,)
    elif doi:
        clause, arguments = "doi = ?", (doi,)
    elif identifier := _scholar_id(source_url):
        clause, arguments = "scholar_id = ?", (identifier,)
    else:
        return None
    with closing(_connect(path)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name = 'documents'").fetchone():
            return None
        row = db.execute(
            "SELECT source_url, source_kind, fetched_at, text, tables FROM documents "
            f"WHERE fetched_at > ? AND {clause} ORDER BY {order} LIMIT 1",
            (time() - ttl, *arguments),
        ).fetchone()
    return CachedDocument(*row[:4], json.loads(row[4])) if row else None


def _public_source_url(url):
    parts = urlsplit(url)
    if parts.scheme in {"http", "https"} and parts.hostname and parts.username is None:
        return urlunsplit(parts._replace(fragment=""))
    return None


async def store_document(source_url, text, tables, *, source_kind, doi=None, scholar_id=None, requested_url=None):
    path, ttl = settings.fulltext_cache_path, settings.fulltext_cache_ttl_seconds
    if path is None or ttl <= 0 or not (text.strip() or tables):
        return
    try:
        if not (url := _public_source_url(source_url)):
            return
        requested = _public_source_url(requested_url) if requested_url else None
        identifier = scholar_id.casefold() if scholar_id and _SCHOLAR_ID.fullmatch(scholar_id) else None
        await asyncio.to_thread(_store, path, ttl, url, requested, source_kind, _doi(doi), identifier, text, tables)
    except (OSError, sqlite3.Error, ValueError) as error:
        log.warning("Full-text cache write skipped (%s)", type(error).__name__)


async def lookup_document(doi, source_url) -> CachedDocument | None:
    path, ttl = settings.fulltext_cache_path, settings.fulltext_cache_ttl_seconds
    if path is None or ttl <= 0:
        return None
    try:
        if not path.is_file():
            return None
        return await asyncio.to_thread(_lookup, path, ttl, doi, source_url)
    except (OSError, sqlite3.Error, ValueError) as error:
        log.warning("Full-text cache lookup skipped (%s)", type(error).__name__)
        return None
