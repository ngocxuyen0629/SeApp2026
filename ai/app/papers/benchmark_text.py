"""Extract bounded benchmark evidence from public PDFs."""

import asyncio
from contextlib import AsyncExitStack, asynccontextmanager, contextmanager
from contextvars import ContextVar
import re
from unicodedata import normalize
from urllib.parse import urlsplit

import httpx

from ..analysis.fulltext import MAX_PDF_BYTES, _is_public_http_url, extract_text

_PUBLIC_URL_TIMEOUT_SECONDS = 13
_DOCUMENT_TIMERS = ContextVar('m3_document_timers', default=())
SECTION = re.compile(
    r"^[ \t]*(?:(?:\d+\.?|[IVX]+\.)\s+)?"
    r"(?P<heading>(?:(?:main |experimental |evaluation )?results|experiments?|"
    r"experimental (?:setup|settings?|evaluation|validation)|evaluation|"
    r"conclusions?|related work|references|bibliography)\b[^\n]{0,45})[ \t]*$",
    re.IGNORECASE | re.MULTILINE,
)


SECTION_END = re.compile(r"conclusions?|related work|references|bibliography", re.I)


EVALUATION = re.compile(r"\b(?:test|evaluat\w*|PCC|MSE|correlation|metrics?|performance)\b", re.I)


TEST_PROTOCOL = re.compile(r"\b(?:test(?:ing)? (?:set|split)|in-domain test(?:ing)?|evaluat\w* on)\b", re.I)
SCORE = re.compile(r"(?<![\w.])\d+(?:\.\d+)?\s*%|(?<![\w.])\d+\.\d+(?![\w.])")
SCORE_TERMS = re.compile(r"\b(?:AutoAttack|mIoU|WER|CER|accuracy|recall|precision|F1|AUC|RMSE|MAE|PCC|SROCC)\b", re.I)
TABLE_NUMBER = r'(?:\d+[a-z]?|[ivxlcdm]+)'


@asynccontextmanager
async def document_read_budget(seconds, *, allow_arxiv_queue_pause=False):
    async with asyncio.timeout(seconds) as timer:
        token = _DOCUMENT_TIMERS.set((*_DOCUMENT_TIMERS.get(),
                                      (asyncio.current_task(), timer, allow_arxiv_queue_pause)))
        try:
            yield
        finally:
            _DOCUMENT_TIMERS.reset(token)


@contextmanager
def pause_document_budget(*, arxiv_queue=False):
    task = asyncio.current_task()
    clock = asyncio.get_running_loop().time
    saved = []
    for owner, timer, allow_arxiv_queue_pause in _DOCUMENT_TIMERS.get():
        if ((owner is task or (arxiv_queue and allow_arxiv_queue_pause))
                and (deadline := timer.when()) is not None and not timer.expired()):
            saved.append((timer, max(0, deadline - clock())))
            timer.reschedule(None)
    try:
        yield
    finally:
        now = clock()
        for timer, left in saved:
            timer.reschedule(now + left)


@asynccontextmanager
async def document_slot(slot, *, arxiv_queue=False):
    async with AsyncExitStack() as stack:
        with pause_document_budget(arxiv_queue=arxiv_queue):
            await stack.enter_async_context(slot)
        yield


async def _validate_public_url(url):
    # The request is admitted only after DNS verifies public addresses for this hop.
    with pause_document_budget():
        async with asyncio.timeout(_PUBLIC_URL_TIMEOUT_SECONDS):
            return await asyncio.to_thread(_is_public_http_url, url)


def benchmark_pattern(name, *, literal=False):
    if literal:
        terms = r"\s+".join(re.escape(part) for part in name.split())
        return re.compile(rf"(?<![\w+‐‑–-])(?<!\w\.){terms}(?!\w|[.‐‑–-]\w|\+)", re.I)
    parts = re.split(r"[-\s]+|(?<=[A-Za-z])(?=\d+$)", name)
    terms = r"[-‐‑–\s]*".join(re.escape(part) for part in parts)
    return re.compile(rf"(?<!\w){terms}(?!\w)", re.I)


def experiment_excerpt(text, name):
    text = normalize("NFKC", text)
    dataset = benchmark_pattern(name)
    headings = list(SECTION.finditer(text))
    passages = []
    for index, heading in enumerate(headings):
        if SECTION_END.match(heading["heading"]):
            continue
        end = headings[index + 1].start() if index + 1 < len(headings) else len(text)
        body = " ".join(text[heading.end():end].split())
        for match in dataset.finditer(body):
            passage = body[max(0, match.start() - 200):match.end() + 650]
            score = len(EVALUATION.findall(passage)) + 5 * len(TEST_PROTOCOL.findall(passage))
            passages.append((score, index, match.start(), heading["heading"], passage))
    if not passages:
        return None
    excerpts = []
    for _, index, offset, heading, passage in sorted(passages, key=lambda item: -item[0]):
        if any(index == section and abs(offset - start) < 650 for section, start, _ in excerpts):
            continue
        excerpts.append((index, offset, f"{heading.strip()}\n{passage}"))
        if len(excerpts) == 3:
            break
    return "\n\n".join(snippet for _, _, snippet in sorted(excerpts))


def score_passages(text, name, metrics):
    """Keep score-bearing clauses with nearby dataset and metric evidence."""
    text = normalize('NFKC', text)
    if references := re.search(r'(?im)^[ \t]*(?:\d+\.?[ \t]+)?(?:references|bibliography)[ \t]*$', text):
        text = text[:references.start()]
    text = ' '.join(text.split())
    dataset = benchmark_pattern(name)
    requested = [benchmark_pattern(metric) for metric in metrics if metric.strip()]
    candidates = []
    for match in SCORE.finditer(text):
        position = match.start()
        immediate = text[max(0, position - 100):match.end() + 100]
        exact = any(pattern.search(immediate) for pattern in requested)
        if not exact and not SCORE_TERMS.search(immediate):
            continue
        context = text[max(0, position - 540):match.end() + 480]
        if not dataset.search(context):
            continue
        close_dataset = dataset.search(immediate) is not None
        priority = (exact, close_dataset, '%' in match.group(), TEST_PROTOCOL.search(context) is not None)
        candidates.append((priority, position, context))
    selected = []
    for _, position, context in sorted(candidates, key=lambda item: item[0], reverse=True):
        if any(abs(position - previous) < 550 for previous, _ in selected):
            continue
        selected.append((position, context))
        if len(selected) == 3:
            break
    return [context for _, context in sorted(selected)]


def fetch_benchmark_pdf(paper):
    """Read open PDFs supplied by the index, without credentials or private redirects."""
    with httpx.Client(timeout=5, follow_redirects=False) as client:
        for url in paper["pdf_urls"][:2]:
            try:
                current = url
                for _ in range(3):
                    if urlsplit(current).username or not _is_public_http_url(current):
                        break
                    with client.stream("GET", current) as response:
                        if response.next_request:
                            current = str(response.next_request.url)
                            continue
                        if not response.is_success:
                            break
                        pdf = bytearray()
                        for chunk in response.iter_bytes():
                            pdf.extend(chunk)
                            if len(pdf) > MAX_PDF_BYTES or (len(pdf) >= 5 and pdf[:5] != b"%PDF-"):
                                break
                        else:
                            if pdf[:5] == b"%PDF-":
                                return current, bytes(pdf)
                        break
            except (httpx.HTTPError, RuntimeError, ValueError):
                continue
    return None


async def fetch_benchmark_resource(client, url, *, pdf=False, allow_request=None, request_headers=None,
                                   max_bytes=MAX_PDF_BYTES, on_http_error=None):
    """Read a public document with bounded redirects and response size."""
    current = url
    try:
        for hop in range(3):
            if urlsplit(current).username or not await _validate_public_url(current):
                return None
            if allow_request is not None and not await allow_request(current):
                return None
            options = {'headers': request_headers} if hop == 0 and request_headers else {}
            async with document_read_budget(7), client.stream('GET', current, follow_redirects=False, **options) as response:
                if response.next_request:
                    current = str(response.next_request.url)
                    continue
                if not response.is_success:
                    if on_http_error is not None and urlsplit(current)[:2] == urlsplit(url)[:2]:
                        on_http_error(response)
                    return None
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > max_bytes or (pdf and len(body) >= 5 and not body.startswith(b'%PDF-')):
                        return None
                if body and (not pdf or body.startswith(b'%PDF-')):
                    return current, bytes(body)
                return None
    except (httpx.HTTPError, RuntimeError, ValueError, TimeoutError):
        return None
    return None
