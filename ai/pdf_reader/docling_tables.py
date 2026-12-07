"""Read tables from selected pages using the optional local Docling models."""

from functools import lru_cache
from io import BytesIO

import pymupdf

from . import open_pdf


@lru_cache(maxsize=1)
def _converter(models_path):
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import AcceleratorOptions, PdfPipelineOptions, TableFormerMode
    from docling.document_converter import DocumentConverter, PdfFormatOption

    options = PdfPipelineOptions(
        artifacts_path=models_path, do_ocr=False, do_table_structure=True,
        accelerator_options=AcceleratorOptions(num_threads=4, device="cpu"),
    )
    options.table_structure_options.mode = TableFormerMode.FAST
    return DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=options)})


def initialize(models_path):
    from docling.datamodel.base_models import InputFormat

    _converter(models_path).initialize_pipeline(InputFormat.PDF)


def _restore_size_labels(rows, cells, page):
    if [text.casefold() for text in rows[0][:2]] != ["size", "model"]:
        return
    if not any(not row[0] and row[1] for row in rows[1:]):
        return

    model_boxes = {
        cell.start_row_offset_idx: cell.bbox for cell in cells
        if cell.start_col_offset_idx == 1 and cell.row_span == 1
        and cell.row_header and cell.bbox and cell.bbox.coord_origin == "TOPLEFT"
    }
    rules = [
        (min(item[1].x, item[2].x), max(item[1].x, item[2].x), item[1].y)
        for drawing in page.get_drawings()
        for item in drawing["items"]
        if item[0] == "l" and abs(item[1].y - item[2].y) < 0.1
    ]
    for cell in cells:
        if not (cell.start_col_offset_idx == 0 and cell.row_header
                and cell.row_span > 1 and cell.bbox and cell.bbox.coord_origin == "TOPLEFT"):
            continue
        start, end = cell.start_row_offset_idx, cell.end_row_offset_idx
        if not 1 < start < end <= len(rows):
            continue
        label = rows[start][0]
        before = model_boxes.get(start - 1)
        last = model_boxes.get(end - 1)
        if not (label and before and last and not rows[start - 1][0]):
            continue
        # Only extend a span when the printed rules enclose both rows and the source has one size label.
        left, right = cell.bbox.l, max(before.r, last.r)
        boundaries = sorted(y for x0, x1, y in rules if x0 <= left + 1 and x1 >= right)
        top = max((y for y in boundaries if y < cell.bbox.t), default=None)
        bottom = min((y for y in boundaries if y > cell.bbox.b), default=None)
        if top is not None and bottom is not None and top < before.t < before.b < last.b < bottom:
            size_column = pymupdf.Rect(left - 1, top, before.l, bottom)
            if " ".join(page.get_text(clip=size_column).split()) == label:
                rows[start - 1][0] = label


def read_tables(pdf, selected, models_path):
    from docling.datamodel.base_models import DocumentStream

    with open_pdf(pdf) as source, pymupdf.open() as excerpt:
        for page in selected:
            excerpt.insert_pdf(source, from_page=page - 1, to_page=page - 1)
        stream = DocumentStream(name="selected.pdf", stream=BytesIO(excerpt.tobytes()))
        document = _converter(models_path).convert(stream).document
        for table in document.tables:
            pages = {item.page_no for item in table.prov}
            if len(pages) != 1:
                continue
            local_page, = pages
            caption = " ".join(table.caption_text(document).split())
            rows = [[" ".join(cell.text.split()) for cell in row] for row in table.data.grid]
            if not (1 <= local_page <= len(selected) and len(rows) >= 2 and len(rows[0]) >= 2):
                continue
            _restore_size_labels(rows, table.data.table_cells, excerpt[local_page - 1])
            lines = [" | ".join(row) for row in rows]
            if caption:
                lines.insert(0, caption)
            yield selected[local_page - 1], "\n".join(lines)
