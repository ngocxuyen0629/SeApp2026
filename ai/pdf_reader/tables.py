"""Read positioned PDF tables matching a dataset or metrics."""

import re

from . import clean_pdf_text, open_pdf

TABLE_CAPTION = re.compile(r"\b(?:Table|Tab\.)\s+(?:\d+|[IVXLCDM]+)\b", re.I)


CELL_NUMBER = re.compile(r"^[\s*]*(?:[-+]?\d+(?:\.\d+)?|\.\d+)(?:\s*[%*]|\s*±\s*\d+(?:\.\d+)?)?\s*$")


_DATASET_AXIS = re.compile(r"datasets?|benchmarks?", re.I)


_AUTHOR_COLUMN = re.compile(r"^ours\b", re.I)


SPLIT = re.compile(r"^(train(?:ing)?|dev(?:elopment)?|validation|test(?:ing)?)$", re.I)


def phrase_pattern(terms):
    return re.compile(r"(?<!\w)(?:" + "|".join(
        r"[-\s]+".join(re.escape(token) for token in re.split(r"[-\s]+", term)) for term in terms
    ) + r")(?!\w)", re.I)


def table_model_columns(header):
    """Identify layouts with benchmarks on rows and model labels on columns."""
    header = [str(value or "") for value in header]
    if not header or not (_DATASET_AXIS.fullmatch(header[0]) or (
        not header[0] and any(_AUTHOR_COLUMN.match(label) for label in header[1:])
    )):
        return None
    models = []
    for label in header[1:]:
        parts = label.split(" | ")
        model = parts[-1]
        if model.startswith("(") and model.endswith(")"):
            model = model[1:-1]
        if len(parts) > 1 and _AUTHOR_COLUMN.match(parts[0]):
            model += " (Ours)"
        models.append(model)
    return models


def _duplicate_column_scopes(grid, index, headers):
    labels = [cell[2].casefold() for cell in headers]
    duplicates = {position for position, label in enumerate(labels) if position and labels.count(label) > 1}
    if not duplicates:
        return {}
    header_y = grid[index][0]
    for y, cells in reversed(grid[:index]):
        if header_y - y > 23:
            break
        aligned = {}
        for left, edge, label in cells:
            position = min(duplicates, key=lambda i: abs(headers[i][0] + headers[i][1] - left - edge))
            if headers[position][0] <= (left + edge) / 2 <= headers[position][1]:
                aligned.setdefault(position, []).append(label)
        if len(aligned) > 1:
            return {str(i): aligned[i][0] if len(aligned.get(i, [])) == 1 else None for i in sorted(duplicates)}
    return dict.fromkeys(str(i) for i in sorted(duplicates))


def _dataset_row_table(grid, lines, index):
    y, first = grid[index]
    width = len(first)
    centers = [(left + right) / 2 for left, right, _ in first]
    headers = []
    scope = ""
    for heading_y, words in reversed(lines):
        if not y - 38 <= heading_y < y:
            continue
        words = sorted(words, key=lambda word: word[0])
        if len(words) == 1:
            scope = scope or words[0][4]
            continue
        if any(CELL_NUMBER.fullmatch(word[4]) for word in words):
            break
        parts = [[] for _ in first]
        for left, _, right, _, value, *_ in words:
            column = min(range(width), key=lambda i: abs(centers[i] - (left + right) / 2))
            parts[column].append(value)
        if all(parts[1:]):
            headers.append([" ".join(part) for part in parts])
        if len(headers) == 2:
            break
    if not headers:
        return None
    header = [" | ".join(dict.fromkeys(label for label in labels if label))
              for labels in zip(*reversed(headers))]
    if not table_model_columns(header):
        return None

    records = []
    previous = y
    for row_y, cells in grid[index:]:
        if (row_y - previous > 18 or len(cells) != width
                or sum(CELL_NUMBER.fullmatch(value) is not None for _, _, value in cells[1:]) < 2):
            break
        if any(min(range(width), key=lambda i: abs(centers[i] - (left + right) / 2)) != column
               for column, (left, right, _) in enumerate(cells)):
            break
        records.append([value for _, _, value in cells])
        previous = row_y
    return (scope, [header, *records]) if records else None


def read_caption_table(page, caption, captions, dataset, metric, *, row_gap=18):
    """Recover a nearby rectangular table from positioned text."""
    x0, y0, x1, y1, label, *_ = caption
    cell_gap = 4 if dataset.search(label) and re.search(r'\bsuccess rate\s*\(SR\)', label, re.I) else 9
    columns_boundary = page.rect.width / 2
    right = columns_boundary if x1 < columns_boundary else page.rect.width
    left_edge = columns_boundary if x0 >= columns_boundary else 0
    adjacent = [other for other in captions if left_edge <= other[0] < right]
    above, header_above, below = (120, 155, 240)
    previous_caption = max((b[3] for b in adjacent if b[3] < y0), default=0)
    top = max(y0 - above, previous_caption)
    header_top = max(y0 - header_above, previous_caption)
    bottom = min([y1 + below, *(b[1] for b in adjacent if b[1] > y1)])
    words = [word for word in page.get_text("words")
             if max(left_edge, x0 - 60) <= word[0] < right and (header_top <= word[1] < y0 or y1 <= word[1] <= bottom)]
    lines = []
    for word in sorted(words, key=lambda value: ((value[1] + value[3]) / 2, value[0])):
        y = (word[1] + word[3]) / 2
        if not lines or y - lines[-1][0] > 3:
            lines.append((y, []))
        lines[-1][1].append(word)
    for above_caption in (True, False):
        nearby = [(y, line) for y, line in lines if (y < y0 if above_caption else y > y1)]
        grid = []
        for y, line in nearby:
            cells = []
            for left, _, edge, _, value, *_ in sorted(line, key=lambda item: item[0]):
                if cells and left - cells[-1][1] < cell_gap:
                    cells[-1] = (cells[-1][0], edge, cells[-1][2] + " " + value)
                else:
                    cells.append((left, edge, value))
            if len(cells) > 1:
                grid.append((y, cells))
        if re.search(r"\b(?:data(?:set)? summary|corpus statistics)\b", label, re.I):
            for (_, names), (_, splits) in zip(grid, grid[1:]):
                if len(splits) < 2 or not all(SPLIT.fullmatch(value) for _, _, value in splits):
                    continue
                aligned = [min(names, key=lambda header: abs((header[0] + header[1] - left - edge) / 2))[2]
                           for left, edge, _ in splits]
                return {"page": page.number + 1, "caption": " ".join(label.split()),
                        "rows": [aligned, [value for _, _, value in splits]]}
        for index, (header_y, headers) in enumerate(grid[:-1]):
            caption_text = " ".join(label.split())
            if (dataset.search(headers[0][2]) and
                    sum(CELL_NUMBER.fullmatch(value) is not None for _, _, value in headers[1:]) >= 2 and
                    (axis := _dataset_row_table(grid, nearby, index))):
                scope, rows = axis
                return {"page": page.number + 1, "caption": caption_text, "scope": scope, "rows": rows}
            if header_y < top:
                continue
            header_text = " ".join(value for _, _, value in headers)
            if not (metric.search(header_text) or dataset.search(header_text)):
                continue
            nearby_headings = [word for y, line in lines if header_y - 17 <= y < header_y
                               for word in line]
            scope = " ".join(value[4] for value in sorted(nearby_headings, key=lambda value: value[0]))
            if metric.search(header_text) and metric.search(headers[0][2]):
                labels = [word for word in nearby_headings
                          if word[2] < headers[0][0] - 8 and word[4].casefold() in {"candidate", "model", "method"}]
                if labels:
                    left, _, edge, _, value, *_ = labels[-1]
                    headers = [(left, edge, value), *headers]
            rows = [[value for _, _, value in headers]]
            centers = [(left + edge) / 2 for left, edge, _ in headers]
            previous_y = header_y
            for y, cells in grid[index + 1:]:
                if y - previous_y > row_gap or not any(CELL_NUMBER.fullmatch(value) for _, _, value in cells):
                    break
                row = [""] * len(headers)
                for left, edge, value in cells:
                    position = min(range(len(headers)), key=lambda index: abs(centers[index] - (left + edge) / 2))
                    row[position] = (row[position] + " " + value).strip()
                rows.append(row)
                previous_y = y
            if len(rows) > 1:
                table = {"page": page.number + 1, "caption": caption_text, "scope": scope, "rows": rows}
                if scopes := _duplicate_column_scopes(grid, index, headers):
                    table["column_scopes"] = scopes
                return table
    return None


def read_pdf_structure(pdf: bytes, dataset: re.Pattern, metrics):
    if any(re.search(r'\bsuccess rate\b', metric, re.I) for metric in metrics):
        metrics = [*metrics, 'SR']
    metric = phrase_pattern(metrics)
    with open_pdf(pdf) as document:
        page_texts = [page.get_text() for page in document]
        tables = _read_tables(document, page_texts, dataset, metric)
    return clean_pdf_text("\n".join(page_texts)), tables


def _read_tables(document, page_texts, dataset, metric):
    tables = []
    for page, page_text in zip(document, page_texts, strict=True):
        if not TABLE_CAPTION.search(page_text) or not (dataset.search(page_text) or metric.search(page_text)):
            continue
        captions = [block for block in page.get_text("blocks") if TABLE_CAPTION.match(" ".join(block[4].split()))]
        for caption in captions:
            if table := read_caption_table(page, caption, captions, dataset, metric):
                tables.append(table)
    return tables
