"""Read selected PDF pages with Docling's Fast table structure model."""

import asyncio
from functools import lru_cache
from io import BytesIO
from threading import Lock
from time import perf_counter
from unicodedata import normalize

import pymupdf

from app.core.config import settings
from .benchmark_sota import table_score
from .benchmark_trace import log
from .benchmark_vision import _caption_below, _continues_table, _TABLE_CAPTION


_slot = Lock()
_SINGLE_PAGE_TIMEOUT_SECONDS = 25
_CONTINUATION_TIMEOUT_SECONDS = 45
_SLOT_WAIT_SECONDS = 4
_SLOT_POLL_SECONDS = .1


class DoclingBusy(RuntimeError):
    pass


@lru_cache(maxsize=1)
def _converter(models_path):
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import AcceleratorOptions, PdfPipelineOptions, TableFormerMode
    from docling.document_converter import DocumentConverter, PdfFormatOption

    # The PDF-only installation has no OCR engine. Use the embedded text layer for cell text.
    options = PdfPipelineOptions(
        artifacts_path=models_path, do_ocr=False, do_table_structure=True,
        accelerator_options=AcceleratorOptions(num_threads=4, device='cpu'),
    )
    options.table_structure_options.mode = TableFormerMode.FAST
    return DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=options)})


def _initialize(models_path):
    from docling.datamodel.base_models import InputFormat

    _converter(models_path).initialize_pipeline(InputFormat.PDF)


async def preload():
    models_path = settings.m3_docling_models_path
    if models_path is None:
        return
    started = perf_counter()
    try:
        await asyncio.to_thread(_initialize, models_path)
    except Exception as error:
        log.warning('M3 docling.preload status=unavailable seconds=%.3f error=%s',
                    perf_counter() - started, type(error).__name__)
    else:
        log.info('M3 docling.preload status=ready seconds=%.3f', perf_counter() - started)


def link_continuations(document, fragments):
    """Inherit the caption and header while anchoring each fragment's rows to its own page."""
    ordered = sorted(fragments, key=lambda fragment: (fragment['page'], fragment['bbox'][1]))
    continuation = {}
    for index, (left, right) in enumerate(zip(ordered, ordered[1:]), 1):
        page = left['page']
        if right['page'] != page + 1 or not (left['caption'] or right['caption']):
            continue
        left_box, right_box = left['bbox'], right['bbox']
        if (left_box[3] < document[page - 1].rect.height * .74
                or right_box[1] > document[page].rect.height * .30
                or any(abs(left_box[i] - right_box[i]) > 18 for i in (0, 2))):
            continue
        trailing = not left['caption']
        if trailing:
            end = _TABLE_CAPTION.match(right['caption'])
            if not end or not _caption_below(document[page], end[1], right_box[3] - 3):
                continue
        elif right['caption']:
            old = _TABLE_CAPTION.match(left['caption'])
            new = _TABLE_CAPTION.match(right['caption'])
            if not (old and new and old[1].casefold() == new[1].casefold()
                    and 'continued' in right['caption'].casefold()):
                continue
        if not _continues_table(document[page - 1], document[page], allow_trailing_caption=trailing):
            continue
        header = left['rows'][0]
        first = right['rows'][0]
        if len(header) < 2 or len(first) != len(header):
            continue
        def key(row):
            return [' '.join(normalize('NFKC', cell).casefold().split()) for cell in row]

        records = right['rows']
        if key(header) == key(first):
            records = records[1:]
        elif not any(table_score(cell) for cell in first[1:]):
            continue
        if records:
            caption = left['caption'] or right['caption']
            continuation[index] = {**right, 'caption': caption, 'rows': [header, *records]}
            if trailing:
                continuation[index - 1] = {**left, 'caption': caption}
    return [continuation.get(index, fragment) for index, fragment in enumerate(ordered)
            if fragment['caption'] or index in continuation]


def _read(pdf, selected, models_path):
    from docling.datamodel.base_models import DocumentStream

    with pymupdf.open(stream=pdf, filetype='pdf') as source, pymupdf.open() as excerpt:
        for page in selected:
            excerpt.insert_pdf(source, from_page=page - 1, to_page=page - 1)
        stream = DocumentStream(name='selected.pdf', stream=BytesIO(excerpt.tobytes()))
    document = _converter(models_path).convert(stream).document
    tables = []
    for table in document.tables:
        local_pages = {item.page_no for item in table.prov}
        caption = ' '.join(normalize('NFKC', table.caption_text(document)).split())
        if len(local_pages) != 1:
            continue
        local_page, = local_pages
        if not 1 <= local_page <= len(selected):
            continue
        page = selected[local_page - 1]
        rows = [[' '.join(cell.text.split()) for cell in row] for row in table.data.grid]
        if rows and rows[0]:
            height = document.pages[local_page].size.height
            box = table.prov[0].bbox.to_top_left_origin(height)
            tables.append({'caption': caption, 'page': page, 'anchor': f'page={page}', 'rows': rows,
                           'bbox': (box.l, box.t, box.r, box.b)})
    with pymupdf.open(stream=pdf, filetype='pdf') as source:
        return link_continuations(source, tables)


async def read_tables(pdf, selected):
    models_path = settings.m3_docling_models_path
    if models_path is None:
        return []
    loop = asyncio.get_running_loop()
    timeout = _CONTINUATION_TIMEOUT_SECONDS if len(selected) > 1 else _SINGLE_PAGE_TIMEOUT_SECONDS
    if not _slot.acquire(blocking=False):
        started = loop.time()
        deadline = started + min(_SLOT_WAIT_SECONDS, timeout)
        while (remaining := deadline - loop.time()) > 0:
            await asyncio.sleep(min(remaining, _SLOT_POLL_SECONDS))
            if loop.time() < deadline and _slot.acquire(blocking=False):
                break
        else:
            raise DoclingBusy('Docling parser is busy')
        timeout -= loop.time() - started
    try:
        pending = loop.run_in_executor(None, _read, pdf, selected, models_path)
    except RuntimeError:
        _slot.release()
        raise
    # Keep the slot occupied until the native parser returns, even after a caller times out.
    pending.add_done_callback(lambda _: _slot.release())
    return await asyncio.wait_for(asyncio.shield(pending), timeout)
