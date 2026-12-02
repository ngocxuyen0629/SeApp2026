"""Correlate Papers workflow events in the AI service log."""

from contextvars import ContextVar
import logging


run_id = ContextVar('papers_trace_run_id', default='-')
log = logging.getLogger('uvicorn.error.seapp.papers')


def record(benchmark, message, *args):
    log.info('M3 run=%s benchmark=%s ' + message, run_id.get(), benchmark, *args)
