"""Read a bounded PDF page image when ordinary SOTA evidence is insufficient."""

import asyncio
from base64 import b64encode
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP
import json
import logging
import re
from statistics import median
from typing import Literal
from unicodedata import normalize

from langchain_core.messages import HumanMessage, SystemMessage
from langsmith import tracing_context
from pydantic import BaseModel, Field, ValidationError, field_validator
import pymupdf

from . import benchmark_models as models
from . import benchmark_sota as sota
from .benchmark_author_evidence import repository_links
from .benchmark_text import SCORE, SCORE_TERMS, SECTION, TABLE_NUMBER, benchmark_pattern


log = logging.getLogger(__name__)
IMAGE_TIMEOUT_SECONDS = 32
_MAX_TABLE_PAGES = 3
_TABLE_CAPTION = re.compile(rf'(?im)^[ \t]*(?:Table|Tab\.)\s+({TABLE_NUMBER})\b[^\n]*')
_CAPTION = re.compile(rf'(?im)^\s*(?:fig(?:ure)?\.?|table|tab\.)\s+{TABLE_NUMBER}\b')
_FIGURE = re.compile(rf'\b(?:fig(?:ure)?\.?|table|tab\.)\s+({TABLE_NUMBER})(?:\s*\(([a-z])\))?', re.I)
_MEASURED = re.compile(r'\b(?:new sota|new record|we achieve|we reach|our method)\b.{0,150}\d+(?:\.\d+)?\s*%', re.I)
_SINGLE_ANSWER = re.compile(r'\b(?:top[- ]?1|pass\s*@\s*1|single[- ]answer)\b', re.I)
_RESULT_CAPTION = re.compile(r'\b(?:results?|performance|comparison)\b', re.I)
_SECONDARY_CAPTION = re.compile(r'\b(?:ablation|base models?|pre[- ]?training|training settings?)\b', re.I)
_SUBSET_CAPTION = re.compile(r"\b(?:on|for)\s+(?:the\s+)?([\w-]+)\s+subset\b", re.I)
_QUOTED_LABEL = re.compile(r"""["“‘]([\w -]{2,40})["”’]""")
_FULL_SCOPE = re.compile(r'\b(?:overall|all datasets|full (?:[\w-]+ )?(?:benchmark|dataset|suite))\b', re.I)
_CENTRAL_SCORE = re.compile(r'^([+-]?\d+(?:\.\d+)?)(?:%|[-−]\d+(?:\.\d+)?,\+\d+(?:\.\d+)?)?$')
_EXPLICIT_SPLIT = re.compile(r'\b(?:test|validation)\s+(?:set|split|partition)\b', re.I)
_EVALUATION_SETUP = re.compile(r'\b(?:evaluat\w*|report\w*|measur\w*|score\w*)\b', re.I)
_MODEL_SIZE = re.compile(r'\b\d+(?:\.\d+)?[bm]\b', re.I)
_SHOT = re.compile(r'\b(zero|few|one|\d+)[- ]shot\b', re.I)


class Reading(BaseModel):
    paper_id: str
    dataset: str = Field(min_length=1, max_length=100)
    model: str = Field(min_length=1, max_length=160)
    variant: str = Field(default='', max_length=80)
    metric: str = Field(min_length=1, max_length=100)
    protocol: str = Field(default='', max_length=220)
    score: str = Field(pattern=r'^[+-]?\d{1,12}(?:\.\d{1,12})?$')
    unit: Literal['%', 'number']
    split: Literal['test', 'validation'] | None = None
    result_quote: str = Field(default='', max_length=650)
    protocol_quote: str = Field(default='', max_length=500)
    figure: str = Field(default='', max_length=40)
    owned: bool = False

    @field_validator('score', mode='before')
    @classmethod
    def score_as_text(cls, value):
        return str(value) if type(value) in (int, float, Decimal) else value

    @field_validator('variant', 'protocol', 'result_quote', 'protocol_quote', 'figure', mode='before')
    @classmethod
    def nullable_text(cls, value):
        return '' if value is None else value


def _word_lines(page, top, bottom):
    clip = pymupdf.Rect(0, top * page.rect.height, page.rect.width, bottom * page.rect.height)
    lines = []
    words = page.get_text('words', clip=clip)
    for word in sorted(words, key=lambda word: word[1]):
        if not lines or abs(word[1] - lines[-1][0][1]) > 2:
            lines.append([])
        lines[-1].append(word)
    return [sorted(line, key=lambda word: word[0]) for line in lines]


def _score_columns(page, top, bottom, *, min_columns=2):
    columns = [tuple((word[0] + word[2]) / 2 for word in line if SCORE.fullmatch(word[4]))
               for line in _word_lines(page, top, bottom)]
    return [row for row in columns if len(row) >= min_columns]


def _caption_below(page, number, ordinate):
    return any(block[1] >= ordinate and (caption := _TABLE_CAPTION.match(normalize('NFKC', block[4])))
               and caption[1].casefold() == number.casefold() for block in page.get_text('blocks'))


def _continues_table(left, right, *, allow_trailing_caption=False):
    leading = normalize('NFKC', right.get_text(clip=pymupdf.Rect(0, 0, right.rect.width, right.rect.height * .29)))
    if SECTION.search(leading):
        return False
    if next_caption := _TABLE_CAPTION.search(leading):
        current = _TABLE_CAPTION.findall(normalize('NFKC', left.get_text()))
        if current:
            return current[-1].casefold() == next_caption[1].casefold() and 'continued' in next_caption[0].casefold()
        candidate_bottom = max((line[0][3] for line in _word_lines(right, .05, .29)
                                if any(SCORE.fullmatch(word[4]) for word in line)), default=0)
        if not (allow_trailing_caption and candidate_bottom and _caption_below(right, next_caption[1], candidate_bottom)):
            return False
    if abs(left.rect.width - right.rect.width) > 5:
        return False
    # shortcut: unlabeled continuations need two aligned rows on each side of the break.
    before = _score_columns(left, .76, .94, min_columns=1)[-2:]
    after = _score_columns(right, .05, .29, min_columns=1)[:2]
    if not before or not after or len({len(row) for row in (*before, *after)}) != 1:
        return False
    columns = tuple(map(median, zip(*before, strict=True)))
    if any(abs(actual - expected) > 5 for row in after for actual, expected in zip(row, columns, strict=True)):
        return False
    if len(before) == len(after) == 2 and len(columns) >= 2:
        return True

    def headers(page, top, bottom):
        return {tuple(sota._key(word[4]) for word in line) for line in _word_lines(page, top, bottom)
                if len(line) > 1 and line[0][4].casefold() in {'model', 'method', 'agent', 'system'}}

    return bool(headers(left, 0, .94) & headers(right, .03, .29))


def choose_page(pdf, plan):
    pages = _choose_pages(pdf, plan, 1)
    return pages[0] if pages else None


def choose_pages(pdf, plan, scope='', *, limit=_MAX_TABLE_PAGES, exclude=()):
    return _choose_pages(pdf, plan, max(1, min(limit, _MAX_TABLE_PAGES)), scope, set(exclude))


def _caption_priority(page, dataset, metrics, task):
    blocks = page.get_text('blocks')
    best = ((False, False, False, False), None)
    for block in blocks:
        caption = normalize('NFKC', block[4]).strip()
        if not _CAPTION.match(caption) or not dataset.search(caption):
            continue
        table = _TABLE_CAPTION.match(caption)
        primary = _RESULT_CAPTION.search(caption) and not _SECONDARY_CAPTION.search(caption)
        subset = _SUBSET_CAPTION.search(caption)
        scoped = bool(subset and not _FULL_SCOPE.search(task) and sota._mentions(subset[1], task)) or any(
            sota._mentions(label, task) for label in _QUOTED_LABEL.findall(caption))
        nearby = ' '.join(item[4] for item in blocks
                          if item[1] <= block[3] + 100 and item[3] >= block[1] - 100)
        has_metric = any(metric.search(nearby) for metric in metrics)
        score = (scoped, bool(table and primary and not subset), bool(primary and not subset), has_metric)
        if score > best[0]:
            best = (score, table[1].casefold() if table and 'continued' not in caption.casefold() else None)
    return best


def _choose_pages(pdf, plan, limit, scope='', exclude=()):
    dataset = benchmark_pattern(plan.name, literal=plan.exact_benchmark_name)
    metrics = [benchmark_pattern(metric) for metric in plan.metrics]
    best = None
    setup_evidence = []
    repositories = []
    with pymupdf.open(stream=pdf, filetype='pdf') as document:
        for page in document:
            text = normalize('NFKC', page.get_text())
            if page.number < 2:
                links = [link['uri'] for link in page.get_links() if isinstance(link.get('uri'), str)]
                repositories.extend(repository_links(text, links))
            if page.number + 1 in exclude:
                continue
            if not dataset.search(text):
                continue
            flattened = ' '.join(text.split())
            for label in _EXPLICIT_SPLIT.finditer(flattened):
                excerpt = flattened[max(0, label.start() - 180):label.end() + 180]
                if dataset.search(excerpt) and _FIGURE.search(excerpt) and _EVALUATION_SETUP.search(excerpt):
                    setup_evidence.append({'page': page.number + 1, 'text': excerpt})
            single_answer = _SINGLE_ANSWER.search(flattened)
            scores = list(SCORE.finditer(text))
            if not scores or not (single_answer or SCORE_TERMS.search(text) or any(metric.search(flattened) for metric in metrics)):
                continue
            captions = [' '.join(text[match.start():match.start() + 220].split()) for match in _CAPTION.finditer(text)]
            main_results = any(_RESULT_CAPTION.search(caption) and not _SECONDARY_CAPTION.search(caption) for caption in captions)
            headline = bool(_MEASURED.search(flattened)) or bool(single_answer and main_results)
            chart_numbers = len(re.findall(r'(?m)^\s*\d+\.\d+\s*$', text))
            metric_mentions = len(SCORE_TERMS.findall(text))
            requested = sum(len(metric.findall(flattened)) for metric in metrics)
            local_scope, table_id = _caption_priority(page, dataset, metrics, f'{plan.task} {scope}')
            priority = (*local_scope, bool(captions), headline, main_results, len(sota._reasoning_modes(flattened)),
                        min(chart_numbers, 20), requested, min(len(scores), 100), metric_mentions)
            if best is None or priority > best[0]:
                best = (priority, page.number, text, table_id)
        if best is None:
            return []
        _, index, text, table_id = best
        first = last = index
        while (table_id is None and first > 0 and first not in exclude and last - first + 1 < limit
               and _continues_table(document[first - 1], document[first])):
            first -= 1
        while (last + 1 < len(document) and last + 2 not in exclude and last - first + 1 < limit
               and _continues_table(document[last], document[last + 1])):
            captions = _TABLE_CAPTION.findall(document[last].get_text()) if table_id else []
            if captions and captions[-1].casefold() != table_id:
                break
            last += 1

        selected = []
        for page_index in range(first, last + 1):
            page = document[page_index]
            table_blocks = [
                (block[1], block[3], normalize('NFKC', block[4]).strip())
                for block in page.get_text('blocks') if _CAPTION.match(block[4])
            ]
            word_lines = _word_lines(page, 0, 1) if first != last else []
            leading_lines = word_lines if page_index == first else [
                line for line in word_lines if line[0][1] <= .29 * page.rect.height
            ]
            selected.append({
                'page': page_index + 1,
                'text': (text if page_index == index else normalize('NFKC', page.get_text()))[:12000],
                'png': _page_png(page),
                'repositories': list(dict.fromkeys(repositories)),
                'setup_evidence': [item for item in setup_evidence if item['page'] != page_index + 1][:5],
                'table_blocks': table_blocks,
                'table_lines': leading_lines,
                'result_lines': word_lines,
            })
        return selected


def _table_header(lines, metrics):
    for index, words in enumerate(lines):
        if len(words) < 2:
            continue
        domain_first = words[0][4].casefold() in {'domain', 'category', 'group', 'subset', 'dataset'}
        model_index = int(domain_first)
        if (words[model_index][4].casefold() not in {'model', 'method', 'network', 'algorithm'}
                or len(words) <= model_index + 1):
            continue
        group = not domain_first and words[1][4].casefold() == 'subset'
        columns = []
        for column, word in enumerate(words[model_index + 1:], model_index + 1):
            label = word[4]
            if not any(pattern.fullmatch(label) for pattern in metrics):
                continue
            percent = column < len(words) - 1 and words[column + 1][4] in {'%', '(%)'}
            columns.append((word[0], label, '%' if percent else 'number'))
        if columns:
            group_end = words[2][0] - 10 if group and len(words) > 2 else None
            domain_start = words[0][0] - 10 if domain_first else None
            return index, (words[model_index][0] - 10, words[model_index + 1][0] - 10,
                           group_end, columns, domain_start)
    return None


def _domain_marks(lines, domain_start, model_start, model_end):
    groups = defaultdict(list)
    method_blocks = {}
    for index, words in enumerate(lines):
        for word in words:
            if domain_start <= word[0] < model_start and any(char.isalpha() for char in word[4]):
                groups[word[5]].append((index, word[4]))
        if method := next((word for word in words if model_start <= word[0] < model_end), None):
            method_blocks[index] = method[5]

    explicit = {}
    centered = defaultdict(set)
    for words in groups.values():
        label = ' '.join(word for _, word in words)
        explicit[words[0][0]] = label
        for index, _ in words:
            if index in method_blocks:
                centered[method_blocks[index]].add(label)
    # A merged label can sit vertically inside the method rows it labels.
    # Extend it to that PDF text block only when the block identifies one group.
    for index, block in method_blocks.items():
        if len(centered[block]) == 1:
            explicit.setdefault(index, next(iter(centered[block])))
    return explicit


def extract_table_rows(plan, pages):
    """Read explicitly linked table rows, preserving the physical copy of each score."""
    metrics = [benchmark_pattern(metric) for metric in plan.metrics]
    domains = [benchmark_pattern(name, literal=plan.exact_benchmark_name) for name in (plan.name, *plan.aliases)]
    tables = {}
    rows = []
    for page in pages:
        blocks = page.get('table_blocks', ())
        for index, (_, bottom, caption) in enumerate(blocks):
            figure = _figure_key(caption)
            if not figure or figure[0] != 'table':
                continue
            continued = 'continued' in caption.casefold()
            if continued:
                prior = tables.get(figure)
                if not prior or prior['last_page'] != page['page'] - 1:
                    continue
            caption_scope = sota.benchmark_in_evidence(plan, caption)
            end = blocks[index + 1][0] if index + 1 < len(blocks) else float('inf')
            lines = [words for words in page.get('result_lines', ()) if bottom <= words[0][1] < end]
            header = _table_header(lines, metrics)
            if not header:
                continue
            start, layout = header
            model_start, model_end, group_end, columns, domain_start = layout
            if continued:
                if layout != prior['layout']:
                    continue
            else:
                if not caption_scope and domain_start is None:
                    continue
                prior = tables[figure] = {'layout': layout, 'page': page['page'], 'caption': sota._flat(caption),
                                          'model': '', 'mode': '', 'domain': '', 'domain_page': None,
                                          'caption_scope': caption_scope, 'groups': [],
                                          'header': ' '.join(word[4] for word in lines[start])}
            prior['last_page'] = page['page']
            body = lines[start + 1:]
            marks = _domain_marks(body, domain_start, model_start, model_end) if domain_start is not None else {}
            prior['groups'].extend(label for label in dict.fromkeys(marks.values()) if label not in prior['groups'])
            last_y = None
            for index, words in enumerate(body):
                y = words[0][1]
                if last_y is not None and y - last_y > 33:
                    break
                if (domain := marks.get(index)) and domain != prior['domain']:
                    prior.update(domain=domain, domain_page=page['page'])
                model = ' '.join(word[4] for word in words if model_start <= word[0] < model_end)
                mode = prior['domain'] if domain_start is not None else ' '.join(
                    word[4] for word in words if group_end and model_end <= word[0] < group_end)
                inherited_model = domain_start is None and mode and mode != prior['mode'] and prior['model']
                if not model and not inherited_model:
                    continue
                for x, label, unit in columns:
                    anchors = [(i, match) for i, word in enumerate(words)
                               if abs(word[0] - x) <= 9 and (match := _CENTRAL_SCORE.fullmatch(word[4]))]
                    if len(anchors) != 1:
                        continue
                    i, match = anchors[0]
                    last_y = y
                    if not prior['caption_scope'] and not any(group.fullmatch(mode) for group in domains):
                        continue
                    raw = ' '.join(word[4] for word in words[i:i + 3]) if (
                        len(words) > i + 2 and words[i + 1][4] == '±') else words[i][4]
                    rows.append({'model': model or prior['model'], 'score': match[1], 'raw_score': raw,
                                 'mode': mode, 'metric': label, 'unit': unit, 'split': None,
                                 'table': f'Table {figure[1]}', 'page': page['page'],
                                 'quote': ' '.join(word[4] for word in words),
                                 'protocol_page': prior['page'], 'protocol_quote': prior['caption'],
                                 'header_quote': prior['header'], 'group_page': prior['domain_page'],
                                 'table_groups': prior['groups']})
                if last_y == y:
                    prior.update(model=model or prior['model'], mode=mode)
    return rows


def _page_png(page):
    scale = min(2.0, 1600 / max(page.rect.width, page.rect.height))
    return page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False, annots=False).tobytes('png')


def upload_review_pages(document, texts, plan, *, image_only):
    """Choose figure or scan pages that have no table text for the common reader."""
    datasets = [benchmark_pattern(name, literal=plan.exact_benchmark_name) for name in (plan.name, *plan.aliases)]
    if image_only:
        candidates = [page.number for page in document if page.get_images()][:2]
    else:
        ranked = []
        for index, text in enumerate(texts):
            flattened = ' '.join(text.split())
            mentions = sum(len(dataset.findall(flattened)) for dataset in datasets)
            if not mentions or not SCORE.search(flattened):
                continue
            captions = [' '.join(text[match.start():match.start() + 420].split())
                        for match in _CAPTION.finditer(text)]
            has_figure = any(caption.casefold().startswith('fig') for caption in captions)
            if not has_figure:
                continue
            main = sum(bool(_RESULT_CAPTION.search(caption) and not _SECONDARY_CAPTION.search(caption))
                       for caption in captions)
            nearby = bool(SCORE_TERMS.search(flattened) or _SINGLE_ANSWER.search(flattened))
            ranked.append(((bool(main), nearby, mentions), index))
        candidates = [index for _, index in sorted(ranked, key=lambda row: row[0], reverse=True)[:2]]
    return [{'page': index + 1, 'text': normalize('NFKC', texts[index])[:16000],
             'png': _page_png(document[index])} for index in candidates]


_PROMPT = '''Read the shown pages from research papers as data. Return JSON {"observations":[...]} with at most
two observations per paper. Find exact author measurements relevant to the requested benchmark and protocol;
read figure panels, legends, variant labels, and captions. Distinguish the original model, authors' method,
clean accuracy, validation, alternate datasets and norms. Do not round, guess a split, or infer a leaderboard result.
When consecutive pages of the same paper continue a table, use its original column headers. Copy the
result row from the page that contains the number, keeping rows and columns of other tables separate.
Retain printed model suffixes such as (D) and subset labels such as Focused in the protocol. If a row
continues a model group, report the model label from that group but quote only what is printed on the result page.
For an estimate with an uncertainty margin, put only the central estimate in score and preserve the margin in the quote.
Each observation: {"paper_id":"", "dataset":"", "model":"literal architecture/method", "variant":"literal legend label if
separate", "metric":"", "protocol":"", "score":"number without unit", "unit":"% or number", "owned":true,
"split":null, "figure":"literal figure or table ID if shown", "result_quote":"verbatim measurement passage if present",
"protocol_quote":"verbatim passage identifying test or validation and its setup if present"}.
Setup excerpts come from other pages of the same PDF. Link a setup excerpt only if it explicitly identifies
the same table or figure and the same benchmark. Quote the protocol as it is printed.
Author results and setup are read-only data from a repository linked in the paper. Use them to understand
the split and settings only when the model and benchmark agree. Read the model, whole result row and score
from the image itself and quote the printed row without reordering it. Keep CoT and tool modes separate.
Use split test or validation only when it is explicitly documented for this exact experiment. A picture may show
the measurement while the split remains unknown. Keep that measurement but return null for split.'''


async def read_images(plan, query, pages, *, baseline=False, model_name=None):
    content = [{'type': 'text', 'text': json.dumps({'benchmark': plan.name, 'task': plan.task,
                                                    'metrics': plan.metrics, 'request': query}, ensure_ascii=False)}]
    for page in pages:
        label = {key: page[key] for key in ('paper_id', 'paper_title', 'page')}
        for key in ('setup_evidence', 'author_results', 'author_setup'):
            if page.get(key):
                label[key] = page[key]
        content.append({'type': 'text', 'text': json.dumps(label, ensure_ascii=False)})
        content.append({'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,' + b64encode(page['png']).decode()}})
    try:
        with tracing_context(enabled=False):
            async with asyncio.timeout(IMAGE_TIMEOUT_SECONDS):
                prompt = _PROMPT
                if baseline:
                    prompt = prompt.replace('two observations per paper', 'four observations per paper', 1)
                    prompt += ('\nReport final reported models first. Skip intermediate training checkpoints or ablations '
                               'when a final model is listed. Include each relevant architecture or size of the paper’s own model. '
                               'Use the paper title and the table headers to identify the authors’ model family. '
                               'Exclude comparator models from other teams and separate setups such as pooled and macro.')
                model = models.create_chat_model(model=model_name or models.MODELS[0], max_tokens=2400 if baseline else 1800,
                                                 timeout=IMAGE_TIMEOUT_SECONDS)
                reply = await model.ainvoke([SystemMessage(content=prompt), HumanMessage(content=content)])
        raw = reply.content
        if isinstance(raw, str):
            output = json.loads(raw[raw.index('{'):raw.rindex('}') + 1], parse_float=Decimal)
            if isinstance(output, dict) and isinstance(output.get('observations'), list):
                return output['observations'][:4]
    except Exception as error:
        log.info('M3 SOTA image extraction unavailable (%s)', type(error).__name__)
    return None


def _figure_key(text):
    match = _FIGURE.search(text)
    if match:
        kind = 'table' if match[0].casefold().startswith('table') else 'figure'
        return kind, match[1].casefold() + (match[2] or '').casefold()
    return None


def _visible_metric(label, text):
    if sota._mentions(label, text):
        return label
    aliases = ('AutoAttack accuracy', 'AutoAttack robust accuracy')
    if sota._key(label) in {sota._key(alias) for alias in aliases}:
        return next((alias for alias in aliases if sota._mentions(alias, text)), None)
    if _SINGLE_ANSWER.fullmatch(re.sub(r'\s+accuracy$', '', label, flags=re.I)) and (alternate := _SINGLE_ANSWER.search(text)):
        return alternate[0]
    return None


def _literal_single_answer_metric(reading, text):
    quote = sota._flat(reading.protocol_quote)
    if ('accuracy' in sota._key(reading.metric) and quote and quote in text
            and _SINGLE_ANSWER.search(reading.protocol) and not sota._SAMPLING.search(reading.protocol)):
        if label := _SINGLE_ANSWER.search(quote):
            return label[0]
    return None


def _same_pdf_table_setup(reading, plan, page, metric):
    """Link an exact row on the selected page to explicit setup for its table."""
    figure = _figure_key(reading.figure)
    if not figure or figure[0] != 'table':
        return False
    setup = sota._flat(reading.protocol_quote)
    quote = sota._flat(reading.result_quote)
    if not (setup and quote and _figure_key(setup) == figure and _EXPLICIT_SPLIT.search(setup)
            and _EVALUATION_SETUP.search(setup)
            and sota._mentions(reading.split, setup) and sota._mentions(reading.protocol, setup)):
        return False
    if not any(setup in sota._flat(item['text']) for item in page.get('setup_evidence', ())):
        return False
    captions = list(_CAPTION.finditer(page['text']))
    if len(captions) != 1:
        return False
    caption = sota._flat(page['text'][captions[0].start():captions[0].start() + 220])
    return (
        _figure_key(caption) == figure
        and quote in sota._flat(page['text'])
        and sota.benchmark_in_evidence(plan, quote)
        and all(sota._mentions(label, quote) for label in (reading.model, reading.variant, metric) if label)
        and bool(sota._verified_unit(reading, quote, page))
        and sota.benchmark_in_evidence(plan, setup)
        and sota.supports_measurement_scope(plan, caption + ' ' + quote, setup, reading.split)
    )


def _author_measurement(reading, plan, page, text, query):
    quote = sota._flat(reading.result_quote)
    sampling = sota._SAMPLING.findall(reading.protocol.casefold())
    if (reading.unit != '%' or not quote or quote not in text or not sota._mentions(reading.model, quote)
            or not sota._verified_unit(reading, quote, page) or reading.split not in (None, 'test')
            or not _SINGLE_ANSWER.search(reading.protocol) or any(choice != ('pass', '1') for choice in sampling)):
        return None
    modes = sota._reasoning_modes(reading.protocol)
    if len(modes) != 1:
        return None
    shots = set(_SHOT.findall(query.casefold())) | set(_SHOT.findall(reading.protocol.casefold()))
    if shots and not shots <= {'0', 'zero'}:
        return None
    model = sota._key(_MODEL_SIZE.sub('', reading.model))
    sizes = {size.casefold() for size in _MODEL_SIZE.findall(reading.model)}
    requested_sizes = {size.casefold() for size in _MODEL_SIZE.findall(query)}
    expected = Decimal(reading.score)
    for record in page.get('author_results', ()):
        if (sota._key(record['model']) != model or sota._key(record['benchmark']) != sota._key(plan.name)
                or record['mode'] not in modes or record['split'] != 'test' or record['shots'] != 0
                or record['sampling'] != 'single-answer' or (sizes and record['size'] not in sizes)
                or (requested_sizes and record['size'] not in requested_sizes)):
            continue
        coverage = (Decimal(record['accuracy']) * 100).quantize(Decimal(1).scaleb(expected.as_tuple().exponent),
                                                                   rounding=ROUND_HALF_UP)
        if coverage != expected:
            continue
        track = 'CoT' if record['mode'] == 'cot' else 'tool-integrated reasoning'
        return {'model': reading.model if sizes else f"{reading.model} {record['size'].upper()}",
                'metric': 'accuracy', 'split': 'test', 'protocol': f'zero-shot single-answer {track}',
                'score': reading.score, 'unit': '%', 'direction': 'higher', 'quote': quote,
                'protocol_quote': record['quote'], 'protocol_source_urls': record['urls']}
    return None


def _continued_measurement(reading, plan, page, paper_pages, direction, model):
    header = paper_pages[0]
    if (header['page'] >= page['page'] or header['url'] != page['url'] or not direction
            or not _figure_key(reading.figure) or not reading.split or not reading.protocol_quote):
        return None
    quote = sota._flat(reading.result_quote)
    if not re.search(r'\bproposed\b|\(ours\)', quote, re.I):
        return None
    captions = [line for line in header['text'].splitlines() if _TABLE_CAPTION.match(line)]
    if (len(captions) != 1 or _figure_key(captions[0]) != _figure_key(reading.figure)
            or not sota.benchmark_in_evidence(plan, captions[0])
            or sota._flat(reading.protocol_quote) not in sota._flat(header['text'])):
        return None
    found = []
    for words in header.get('table_lines', ()):
        markers = [(index, 'validation' if word[4].casefold() in {'val', 'validation'} else 'test')
                   for index, word in enumerate(words) if word[4].casefold() in {'val', 'validation', 'test'}]
        if len(markers) != 2 or {split for _, split in markers} != {'test', 'validation'}:
            continue
        columns = []
        for (start, split), (stop, _) in zip(markers, [markers[1], (len(words), None)], strict=True):
            column = ' '.join(word[4] for word in words[start:stop])
            if _visible_metric(reading.metric, column):
                columns.append((words[start][0], split, column))
        if len(columns) == 2:
            found.append(columns)
    if len(found) != 1:
        return None
    for words in page.get('table_lines', ()):
        if quote != ' '.join(word[4] for word in words):
            continue
        scores = [word for word in words if SCORE.fullmatch(word[4])]
        if len(scores) != 2:
            continue
        for (x, split, column), score in zip(found[0], scores, strict=True):
            raw = score[4].removesuffix('%').strip()
            unit = '%' if '%' in (column + score[4]) else 'number'
            if (split == reading.split and Decimal(raw) == Decimal(reading.score) and abs(score[0] - x) <= 12
                    and unit == reading.unit and sota._key(reading.protocol) == sota._key(column)
                    and sota.supports_measurement_scope(plan, captions[0], column, split, column=column)):
                return {'model': model, 'metric': reading.metric, 'split': split, 'protocol': reading.protocol,
                        'score': reading.score, 'unit': unit, 'direction': direction, 'quote': quote,
                        'protocol_quote': f'{captions[0]} {column}',
                        'protocol_source_urls': [f"{header['url'].split('#', 1)[0]}#page={header['page']}"]}
    return None


def ground_table_reading(plan, pages, value, *, cells=None):
    """Match one visual reading to a unique physical table cell and its separate header source."""
    try:
        reading = Reading.model_validate(value)
    except ValidationError:
        return None
    datasets = [benchmark_pattern(name, literal=plan.exact_benchmark_name) for name in (plan.name, *plan.aliases)]
    if reading.split or not any(pattern.fullmatch(reading.dataset) for pattern in datasets):
        return None
    if any(page.get('paper_id') not in (None, reading.paper_id) for page in pages):
        return None
    if len({page['url'] for page in pages if page.get('url')}) > 1:
        return None
    if cells is None:
        cells = extract_table_rows(plan, pages)
    figure = _figure_key(reading.figure)
    variant = reading.variant if reading.variant and not sota._mentions(reading.variant, reading.model) else ''
    model = sota._key(' '.join(filter(None, (reading.model, variant))))
    candidates = [cell for cell in cells if _figure_key(cell['table']) == figure]
    group_labels = {label for cell in candidates for label in [cell['mode'], *cell.get('table_groups', ())] if label}
    stated_groups = {label for label in group_labels if sota._mentions(label, reading.protocol)
                     or sota._mentions(label, reading.result_quote)}
    matches = [
        cell for cell in candidates
        if sota._key(cell['model']) == model
        and sota._key(cell['metric']) == sota._key(reading.metric)
        and Decimal(cell['score']) == Decimal(reading.score) and cell['unit'] == reading.unit
        and (not stated_groups or stated_groups == {cell['mode']})
    ]
    return matches[0] if len(matches) == 1 else None


def _visual_table_cell(row, pages, cell, *, protocol=''):
    source = next(page for page in pages if page['page'] == cell['page'])
    return sota.VisualObservation(
        paper_title=row['title'], source_url=source['url'], page=cell['page'],
        model=cell['model'], metric=cell['metric'], score=cell['score'],
        unit=cell['unit'], protocol=cell['mode'] or protocol,
    )


def _named_model(model, query):
    if model.isupper() and model.isalnum() and len(model) <= 5:
        return bool(re.search(rf'(?<!\w){re.escape(model)}(?!\w)', query))
    return sota._mentions(model, query)


def _missing_domain_rows(cells, datasets, query, existing):
    scoped = [cell for cell in cells if cell['group_page'] and
              any(pattern.fullmatch(cell['mode']) for pattern in datasets)]
    if not scoped:
        return []
    requested = [cell for cell in scoped if _named_model(cell['model'], query)]
    if requested:
        return requested[:2]
    if existing:
        return []
    by_page = {}
    for cell in scoped:
        by_page.setdefault(cell['page'], cell)
    return list(by_page.values())[:2]


def verified_and_provisional(values, plan, pages, rows, sources, citing_ids, *, query='', allow_image_only=False):
    ranked, provisional = [], []
    datasets = [benchmark_pattern(name, literal=plan.exact_benchmark_name) for name in (plan.name, *plan.aliases)]
    by_paper = defaultdict(list)
    for page in pages:
        by_paper[page['paper_id']].append(page)
    layout_rows = {paper_id: extract_table_rows(plan, paper_pages) for paper_id, paper_pages in by_paper.items()
                   if len(paper_pages) > 1 and len({page['url'] for page in paper_pages}) == 1}
    for value in values:
        try:
            reading = Reading.model_validate(value)
        except ValidationError:
            continue
        paper_pages = by_paper[reading.paper_id]
        if not paper_pages or not reading.owned or not any(pattern.fullmatch(reading.dataset) for pattern in datasets):
            continue
        if cells := layout_rows.get(reading.paper_id):
            row_claim = reading.model_copy(update={'split': None}) if reading.split else reading
            grounded = ground_table_reading(plan, paper_pages, row_claim, cells=cells)
            if grounded and not reading.split:
                provisional.append(_visual_table_cell(rows[reading.paper_id], paper_pages, grounded,
                                                      protocol=reading.protocol))
                continue
            if not grounded and any(cell['mode'] and _figure_key(cell['table']) == _figure_key(reading.figure)
                                    for cell in cells):
                # A verbatim result row does not establish the group it belongs to.
                continue
        page = paper_pages[0]
        if len(paper_pages) > 1:
            quote = sota._flat(reading.result_quote)
            matches = [candidate for candidate in paper_pages if quote and quote in sota._flat(candidate['text'])]
            if len(matches) != 1:
                continue
            page = matches[0]
        text = ' '.join(page['text'].split())
        if not text and allow_image_only:
            provisional.append(sota.VisualObservation(
                paper_title=rows[reading.paper_id]['title'], source_url=page['url'], page=page['page'],
                model=reading.model, metric=reading.metric, score=reading.score, unit=reading.unit,
                protocol=reading.protocol,
            ))
            continue
        linked_text = ' '.join(candidate['text'] for candidate in paper_pages if candidate['url'] == page['url'])
        scope = reading.protocol
        metric = _visible_metric(reading.metric, text)
        observed_metric = metric or _visible_metric(reading.metric, linked_text) or _literal_single_answer_metric(reading, text)
        variant = '' if re.fullmatch(r'(?:ours|proposed)(?::.*)?', reading.variant.strip(), re.I) else reading.variant
        if not all(sota._mentions(item, text) for item in (reading.model, variant) if item):
            continue
        if not any(Decimal(token[0]) == Decimal(reading.score) for token in re.finditer(sota._NUMBER, text)):
            continue
        row = rows[reading.paper_id]
        if page.get('author_results') and (measurement := _author_measurement(reading, plan, page, text, query)):
            ranked.append(sota._ranked(row, page, citing_ids, measurement))
            continue
        if not observed_metric:
            continue
        name = ' '.join(filter(None, (variant, reading.model)))
        direction = sota._KNOWN_DIRECTIONS.get(sota._METRIC_ALIASES.get(sota._key(observed_metric), observed_metric))
        if not direction and ('accuracy' in sota._key(observed_metric) or _SINGLE_ANSWER.fullmatch(observed_metric)):
            direction = 'higher'
        if not page.get('requires_scoped_columns') and (
                continued := _continued_measurement(reading, plan, page, paper_pages, direction, name)):
            ranked.append(sota._ranked(row, page, citing_ids, continued))
            continue
        if (metric and reading.split and direction and scope and reading.protocol_quote
                and not page.get('requires_scoped_columns')):
            document_sources = [page, *(s for s in sources[reading.paper_id] if s.get('url') == page['url'])]
            claim = dict(paper_id=reading.paper_id, source=0, model=name, metric=metric, split=reading.split,
                         score=reading.score, unit=reading.unit, direction=direction, protocol=scope,
                         quote=reading.result_quote, protocol_quote=reading.protocol_quote)
            verified = sota.extract_verified([claim], plan, rows, {reading.paper_id: document_sources}, citing_ids)
            if verified:
                ranked.extend(verified)
                continue
            setup = ' '.join(reading.protocol_quote.split())
            result_quote = ' '.join(reading.result_quote.split())
            figure = _figure_key(reading.figure)
            if (_same_pdf_table_setup(reading, plan, page, metric) or (
                    figure and figure == _figure_key(setup) == _figure_key(result_quote) and result_quote in text
                    and all(sota._mentions(label, result_quote) for label in (reading.model, metric, variant) if label)
                    and sota._verified_unit(reading, result_quote, page)
                    and any(setup in ' '.join(source['text'].split()) for source in document_sources)
                    and sota.benchmark_in_evidence(plan, setup)
                    and sota.supports_measurement_scope(plan, result_quote, setup, reading.split)
                    and sota._mentions(reading.split, setup) and sota._mentions(scope, setup))):
                measurement = {**claim, 'quote': result_quote, 'protocol_quote': setup}
                measurement.pop('paper_id')
                measurement.pop('source')
                ranked.append(sota._ranked(row, page, citing_ids, measurement))
                continue
        provisional.append(sota.VisualObservation(paper_title=row['title'], source_url=page['url'], page=page['page'],
                                                   model=name, metric=observed_metric, score=reading.score,
                                                   unit=reading.unit, protocol=scope))
    for paper_id, cells in layout_rows.items():
        row = rows[paper_id]
        existing = [item for item in (*ranked, *provisional) if item.paper_title == row['title']]
        for cell in _missing_domain_rows(cells, datasets, query, existing):
            observation = _visual_table_cell(row, by_paper[paper_id], cell)
            if not any((item.page, item.model, item.metric, item.score) ==
                       (observation.page, observation.model, observation.metric, observation.score) for item in existing):
                provisional.append(observation)
    return ranked, provisional
