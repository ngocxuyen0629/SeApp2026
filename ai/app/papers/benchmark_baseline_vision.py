"""Locate PDF evidence with Clef and read up to two pages."""

from decimal import Decimal
import re
from time import perf_counter
from unicodedata import normalize

import pymupdf
from pydantic import ValidationError

from . import benchmark_models as models, benchmark_vision as vision
from .benchmark_baseline import (
    BaselineMeasurement, dataset_column_caption, distinct, from_author_tables, from_captioned_success_table, source_anchor,
)
from .benchmark_docling import read_tables as read_docling_tables
from .benchmark_evidence import read_document_tables
from .benchmark_text import benchmark_pattern
from .benchmark_trace import record

_TABLE = re.compile(r'^\s*Table\s+(\d+[a-z]?)\b', re.I)
_NUMBER = re.compile(r'(?<![\w.,@])\d+(?:\.\d+)?(?![\w.,])')
_NO_SUBTITLES = re.compile(r'without subtitles?|no subtitles?|w\s*/\s*o\s+sub', re.I)
_WITH_SUBTITLES = re.compile(r'(?<!out )\bwith subtitles?|w\s+sub\.', re.I)
_POOL = re.compile(r'\b(pooled|macro)\b', re.I)
_NAMED_SUBSET = re.compile(r'\b([A-Z][A-Za-z0-9-]{2,})\s+subset\b')
_THINKING_MODE = re.compile(r'\((non[- ]thinking|thinking)\)|\b(non[- ]thinking|thinking)\s+mode\b', re.I)
_OVERALL = re.compile(r'\b(?:overall|aggregate|main benchmark|điểm tổng|tổng thể)\b', re.I)
_MODEL_HEADER = re.compile(r'^\s*(?:method|model|agent|system)\s{2,}', re.I)


def _key(value):
    return ''.join(char for char in normalize('NFKC', value).casefold() if char.isalnum())


def matches_pdf_title(pdf, title):
    with pymupdf.open(stream=pdf, filetype='pdf') as document:
        if not len(document):
            return False
        title_key = _key(title)
        return bool(title_key and (title_key == _key((document.metadata or {}).get('title') or '')
                                   or title_key in _key(document[0].get_text()[:2200])))


def _dataset(plan):
    names = ('[-‐‑–\\s]*'.join(map(re.escape, re.split(r'[-\s]+', name))) for name in (plan.name, *plan.aliases))
    # Some PDFs join a subtitle footnote directly to the dataset label.
    return re.compile(r'(?<!\w)(?:' + '|'.join(names) + r')(?=\W|$|w(?:/o)?\s*sub\b)', re.I)


def _dataset_column_excerpt(text, plan, title, dataset):
    lines = text.splitlines()
    captions = [index for index, line in enumerate(lines) if _TABLE.match(line)]
    for start, end in zip(captions, (captions + [len(lines)])[1:], strict=True):
        for header in range(start + 1, end):
            if not (_MODEL_HEADER.match(lines[header]) and dataset.search(lines[header])):
                continue
            caption = ' '.join('\n'.join(lines[start:header]).split('\n\n', 1)[0].split())
            if details := dataset_column_caption(plan, title, caption):
                owner = _label(details[0])
                rows = [line.strip() for line in lines[header + 1:end]
                        if owner.match(line.strip()) and _NUMBER.search(line)]
                if rows:
                    return '\n'.join([caption, lines[header].strip(), *rows[:4]])
            break
    return ''


def _candidates(document, plan, query, covered_pages=(), *, title=''):
    dataset = _dataset(plan)
    qualifiers = set(re.findall(r'[^\W\d_]{4,}', f'{query} {" ".join(plan.metrics)}'.casefold()))
    choices = []
    for page in document:
        if page.number + 1 in covered_pages:
            continue
        text = page.get_text()
        hits = list(dataset.finditer(text))
        if not hits:
            continue
        captions = [line for line in text.splitlines() if _TABLE.match(line)]
        windows = [' '.join(text[max(0, m.start() - 105):m.end() + 225].split()) for m in hits]
        def priority(window):
            return sum(term in window.casefold() for term in qualifiers), min(len(_NUMBER.findall(window)), 12)
        windows.sort(key=priority, reverse=True)
        table = _dataset_column_excerpt(page.get_text(sort=True), plan, title, dataset) if captions and title else ''
        choices.append(((bool(table and _OVERALL.search(query)), bool(captions), *priority(windows[0])),
                        {'id': page.number + 1, 'title': f'PDF page {page.number + 1}',
                         'abstract': '\n'.join([part for part in [table, *captions[:5], *windows[:5]] if part]),
                         'dataset_column_table': bool(table)}))
    return [row for _, row in sorted(choices, key=lambda choice: choice[0], reverse=True)[:12]]


def _label(label):
    words = re.findall(r'\w+', label)
    return re.compile(r'(?<!\w)' + r'[\W_]*'.join(map(re.escape, words)) + r'(?!\w)', re.I)


def _word_center(word):
    return (word[0] + word[2]) / 2


def _cell_column(reading, layout, line, start):
    numbers = [number[0] for number in _NUMBER.finditer(line, start)]
    found = [(index, values) for index, words in enumerate(layout)
             if (values := [word for word in words if _NUMBER.fullmatch(word[4].removesuffix('%'))])
             and [word[4].removesuffix('%') for word in values] == numbers]
    if len(found) != 1:
        return False
    index, values = found[0]
    if _label(reading.model).search(line):
        return len(values) == 1 and Decimal(values[0][4].removesuffix('%')) == Decimal(reading.score)
    model = _key(reading.model)
    tail = reading.model.rsplit('-', 1)[-1]
    alias = _key(tail) if re.fullmatch(r'[A-Za-z]+\d+', tail) else None
    for pos in range(index - 1, max(index - 45, -1), -1):
        words = layout[pos]
        headers = [(_word_center(left) + _word_center(right)) / 2
                   for i, left in enumerate(words) for j, right in enumerate(words[i:i + 3], i)
                   if _key(''.join(word[4] for word in words[i:j + 1])) in {model, alias}]
        if len(headers) != 1:
            continue
        center = headers[0]
        # The tier below a merged model heading may identify a WER or CER subcolumn.
        headings = [word for word in layout[pos + 1] if _key(word[4]) == _key(reading.metric)] if pos + 1 < index else []
        if headings:
            nearest = min(headings, key=lambda word: abs(_word_center(word) - center))
            if abs(_word_center(nearest) - center) <= 22:
                center = _word_center(nearest)
        value = min(values, key=lambda word: abs(_word_center(word) - center))
        return abs(_word_center(value) - center) <= 10 and Decimal(value[4].removesuffix('%')) == Decimal(reading.score)
    return False


def ground_baseline(plan, query, paper_id, title, url, pages, observation):
    try:
        reading = vision.Reading.model_validate(observation)
    except ValidationError:
        record(plan.name, 'vision.rejected paper=%s reason=invalid_observation', paper_id)
        return None
    dataset = _dataset(plan)
    subset = _NAMED_SUBSET.search(query)
    family = re.sub(r'[\s-]+\d+(?:\.\d+)?[bm]$', '', reading.model, flags=re.I)
    metric_key = _key(reading.metric)
    metric_names = {'wer': 'worderrorrate', 'cer': 'charactererrorrate', 'acc': 'accuracy', 'passat1': 'pass1'}
    metric = metric_names.get(metric_key, metric_key)
    hints = [_key(item) for item in plan.metrics]
    table = _TABLE.match(reading.figure)
    labeled_dataset = dataset.fullmatch(reading.dataset) or (
        subset and _label(subset[1]).search(reading.dataset) and dataset.search(reading.dataset))
    if (reading.paper_id != paper_id or not reading.owned or not table or not labeled_dataset
            or not any(metric in metric_names.get(hint, hint) or metric_names.get(hint, hint) in metric for hint in hints)):
        record(plan.name, 'vision.rejected paper=%s reason=observation_scope', paper_id)
        return None
    quote = _key(reading.result_quote)
    if not quote:
        record(plan.name, 'vision.rejected paper=%s reason=missing_quote', paper_id)
        return None
    options = []
    for page in pages:
        lines = page['text'].splitlines()
        captions = [(i, m[1].casefold()) for i, line in enumerate(lines) if (m := _TABLE.match(line))]
        for (start, figure), (stop, _) in zip(captions, [*captions[1:], (len(lines), '')], strict=True):
            if figure != table[1].casefold():
                continue
            for index in range(start + 1, stop):
                line = lines[index]
                match = dataset.search(line)
                if not match:
                    continue
                label = re.split(r'\s+(?=\d)', line[match.start():], maxsplit=1)[0]
                # The printed row and aligned column can recover an accurate score even
                # when Luna copied neighboring numbers into its quote.
                if quote not in _key(line) and _key(label) not in quote:
                    continue
                if subset and not _label(subset[1]).search(line):
                    continue
                header = lines[max(start + 1, index - 45):index]
                if _key(family) not in _key(title) and not any(
                    _label(reading.model).search(heading) and re.search(r'\bours\b', heading, re.I)
                    for heading in [line, *header]
                ):
                    continue
                if not _cell_column(reading, page.get('layout', []), line, match.end()):
                    continue
                caption = ' '.join(lines[start:start + 4])
                pooled = _POOL.search(line)
                protocol = f'{subset[1]} subset' if subset else ''
                if _NO_SUBTITLES.search(line):
                    if _WITH_SUBTITLES.search(query):
                        continue
                    protocol = 'Without subtitles'
                elif _WITH_SUBTITLES.search(line):
                    if _NO_SUBTITLES.search(query):
                        continue
                    protocol = 'With subtitles'
                elif _NO_SUBTITLES.search(query) or _WITH_SUBTITLES.search(query):
                    continue
                if pooled:
                    style = pooled[1].casefold()
                    if (requested := _POOL.search(query)) and requested[1].casefold() != style:
                        continue
                    languages = re.search(r'\b(\d+)\s+languages\b', caption, re.I)
                    protocol = style.capitalize() + (f' across {languages[1]} languages' if languages else '')
                elif _POOL.search(query):
                    continue
                if not protocol and reading.protocol and _key(reading.protocol) in _key(line + caption):
                    protocol = reading.protocol
                modes = {_key(mode[1] or mode[2]) for mode in _THINKING_MODE.finditer(caption)}
                if len(modes) == 1:
                    mode = 'Non-thinking mode' if 'nonthinking' in modes else 'Thinking mode'
                    protocol = ' · '.join(filter(None, (protocol, mode)))
                split = reading.split if reading.split and re.search(
                    rf'\b{reading.split}\s+(?:sets?|splits?|partitions?)\b', caption + ' ' + line, re.I) else ''
                options.append(BaselineMeasurement(
                    paper_title=title, model=reading.model, metric=reading.metric, split=split, protocol=protocol,
                    score=reading.score, unit=reading.unit, source_url=source_anchor(url, f"page={page['page']}"),
                    page=page['page'], table=f'Table {figure}', quote=' '.join(line.split()),
                ))
    if len(options) != 1:
        record(plan.name, 'vision.rejected paper=%s reason=printed_cell_match matches=%d', paper_id, len(options))
        return None
    return options[0]


async def read_baselines(client, plan, query, paper_id, title, url, pdf, *, covered_pages=(), review=None):
    with pymupdf.open(stream=pdf, filetype='pdf') as document:
        candidates = _candidates(document, plan, query, covered_pages, title=title)
        record(plan.name, 'clef.candidates paper=%s pages=%s', paper_id, [row['id'] for row in candidates])
        if not candidates:
            return []
        labels = await models.decide(
            client, candidates,
            f'Find author result tables for {plan.name}. Task: {plan.task}. Requested scope: {query}. '
            'Require the actual numeric table on this page. A reference to a table on another page is other.',
            {'table': 'Contains the actual numeric result table for this benchmark.',
             'other': 'No such table is printed on the page.'},
        )
        selected = [row['id'] for row in candidates if labels and labels.get(row['id'], ('other',))[0] == 'table'][:2]
        if _OVERALL.search(query):
            preferred = next((row['id'] for row in candidates if row['dataset_column_table']), None)
            if preferred is not None and preferred not in selected:
                record(plan.name, 'clef.aggregate_recovered paper=%s page=%s clef_selected=%s', paper_id, preferred, selected)
                selected = [preferred, *selected][:max(1, len(selected))]
        record(plan.name, 'clef.selection paper=%s selected=%s status=%s', paper_id, selected,
               'ok' if labels is not None else 'unavailable')
        if not selected:
            return []
        selected_pages = [document[number - 1] for number in selected]
        texts = [page.get_text(sort=True) for page in selected_pages]
        structured = []
        if any('success rate' in metric.casefold() for metric in plan.metrics):
            for table in read_document_tables(selected_pages, texts, plan.name, plan.metrics, discovery=True):
                structured.extend(from_captioned_success_table(plan, title, url, table))
        # These requests use the visual reader's protocol-level grounding checks.
        if not any(pattern.search(query) for pattern in (_NO_SUBTITLES, _WITH_SUBTITLES, _POOL, _NAMED_SUBSET,
                                                         _THINKING_MODE)):
            if structured:
                record(plan.name, 'vision.structured paper=%s scores=%d', paper_id, len(structured))
                return distinct(structured)
            start = perf_counter()
            try:
                tables = await read_docling_tables(pdf, selected)
                if tables:
                    paper = {'id': paper_id, 'title': title, 'publication_date': None}
                    text = '\n'.join(page.get_text(sort=True) for page in document)
                    structured = from_author_tables(plan, paper, url, text, tables)
                record(plan.name, 'docling.result paper=%s tables=%d accepted=%d seconds=%.3f',
                       paper_id, len(tables), len(structured), perf_counter() - start)
            except Exception as error:
                record(plan.name, 'docling.error paper=%s type=%s seconds=%.3f',
                       paper_id, type(error).__name__, perf_counter() - start)
            if structured:
                return distinct(structured)
        pages = []
        for number, page, text in zip(selected, selected_pages, texts, strict=True):
            scale = min(2, 1600 / max(page.rect.width, page.rect.height))
            pages.append({'paper_id': paper_id, 'paper_title': title, 'url': url, 'page': number, 'text': text,
                          'layout': vision._word_lines(page, 0, 1),
                          'png': page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False, annots=False).tobytes('png')})
    readings = await vision.read_images(plan, f'{query}\nRead the exact author measurement from a visible table. '
                                        'Include table number and the whole literal result row.', pages, baseline=True)
    if review is not None:
        review(readings, pages)
    grounded = [row for observation in readings or ()
                if (row := ground_baseline(plan, query, paper_id, title, url, pages, observation))]
    record(plan.name, 'luna.result paper=%s status=%s returned=%d accepted=%d', paper_id,
           'ok' if readings is not None else 'unavailable', len(readings or ()), len(grounded))
    if structured:
        record(plan.name, 'vision.structured paper=%s scores=%d', paper_id, len(structured))
    return distinct([*grounded, *structured])
