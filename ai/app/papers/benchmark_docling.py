"""Read selected PDF pages with Docling's Fast table structure model."""

import asyncio
from functools import lru_cache
from io import BytesIO
from threading import Lock
from time import perf_counter

import pymupdf

from app.core.config import settings
from .benchmark_trace import log


_slot = Lock()
_PARSE_TIMEOUT_SECONDS = 25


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
        caption = ' '.join(table.caption_text(document).split())
        if len(local_pages) != 1 or not caption:
            continue
        local_page, = local_pages
        if not 1 <= local_page <= len(selected):
            continue
        page = selected[local_page - 1]
        rows = [[' '.join(cell.text.split()) for cell in row] for row in table.data.grid]
        if rows and rows[0]:
            tables.append({'caption': caption, 'page': page, 'anchor': f'page={page}', 'rows': rows})
    return tables


async def read_tables(pdf, selected):
    models_path = settings.m3_docling_models_path
    if models_path is None or not _slot.acquire(blocking=False):
        return []
    pending = asyncio.get_running_loop().run_in_executor(None, _read, pdf, selected, models_path)
    # Keep the slot occupied until the native parser returns, even after a caller times out.
    pending.add_done_callback(lambda _: _slot.release())
    return await asyncio.wait_for(asyncio.shield(pending), _PARSE_TIMEOUT_SECONDS)
