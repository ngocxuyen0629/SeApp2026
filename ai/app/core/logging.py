"""Shared logger setup so every module logs in one greppable format.

Format: `time level logger message`, with messages written as key=value pairs and a tag in
square brackets (for example `[m2]` for the clarification profile, `[paper-search]` for search).
Never log user text or secrets: log ids, counts, lengths and error types instead.
"""
import logging
import os

_FORMAT = "%(asctime)s %(levelname)-5s %(name)s %(message)s"


def get_logger(name: str) -> logging.Logger:
    logger = logging.getLogger(name)
    if not any(getattr(h, "_seapp", False) for h in logger.handlers):
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter(_FORMAT))
        handler._seapp = True  # type: ignore[attr-defined]
        logger.addHandler(handler)
        logger.propagate = False
    logger.setLevel(os.getenv("LOG_LEVEL", "INFO").upper())
    return logger
