"""Collect provider parameters for the current search without sharing state across runs."""

from contextvars import ContextVar
from dataclasses import dataclass, field

from .schemas import QueryAttempt


@dataclass
class AttemptLog:
    index: int = 0
    attempts: list[QueryAttempt] = field(default_factory=list)


attempt_log: ContextVar[AttemptLog | None] = ContextVar("paper_query_attempts", default=None)


def start_attempt(provider: str, query: str, **filters: str | int) -> QueryAttempt | None:
    log = attempt_log.get()
    if log is None:
        return None
    attempt = QueryAttempt(index=log.index, provider=provider, query=query, status="error", filters=filters)
    log.attempts.append(attempt)
    return attempt


def finish_attempt(attempt: QueryAttempt | None, papers: list, *, cached: bool = False):
    if attempt is not None:
        attempt.status = "cached" if cached else "results" if papers else "empty"
    return papers
