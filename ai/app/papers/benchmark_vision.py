"""Read a bounded PDF page image when ordinary SOTA evidence is insufficient."""

import asyncio
from base64 import b64encode
from decimal import Decimal, ROUND_HALF_UP
import json
import logging
import re
from typing import Literal
from unicodedata import normalize

from langchain_core.messages import HumanMessage, SystemMessage
from langsmith import tracing_context
from pydantic import BaseModel, Field, ValidationError, field_validator
import pymupdf

from . import benchmark_models as models
from . import benchmark_sota as sota
from .benchmark_author_evidence import repository_links
from .benchmark_text import SCORE, SCORE_TERMS, benchmark_pattern


log = logging.getLogger(__name__)
IMAGE_TIMEOUT_SECONDS = 32
_CAPTION = re.compile(r'(?im)^\s*(?:fig(?:ure)?\.?|table)\s+\d+\b')
_FIGURE = re.compile(r'\b(?:fig(?:ure)?\.?|table)\s+(\d+[a-z]?)(?:\s*\(([a-z])\))?', re.I)
_MEASURED = re.compile(r'\b(?:new sota|new record|we achieve|we reach|our method)\b.{0,150}\d+(?:\.\d+)?\s*%', re.I)
_SINGLE_ANSWER = re.compile(r'\b(?:top[- ]?1|pass\s*@\s*1|single[- ]answer)\b', re.I)
_RESULT_CAPTION = re.compile(r'\b(?:results?|performance|comparison)\b', re.I)
_SECONDARY_CAPTION = re.compile(r'\b(?:ablation|base models?|pre[- ]?training|training settings?)\b', re.I)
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


def choose_page(pdf, plan):
    dataset = benchmark_pattern(plan.name)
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
            priority = (bool(captions), headline, main_results, len(sota._reasoning_modes(flattened)),
                        min(chart_numbers, 20), requested, min(len(scores), 100), metric_mentions)
            if best is None or priority > best[0]:
                best = (priority, page.number, text)
        if best is None:
            return None
        _, index, text = best
        page = document[index]
        return {'page': index + 1, 'text': text[:12000], 'png': _page_png(page),
                'repositories': list(dict.fromkeys(repositories)),
                'setup_evidence': [item for item in setup_evidence if item['page'] != index + 1][:5]}


def _page_png(page):
    scale = min(2.0, 1600 / max(page.rect.width, page.rect.height))
    return page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False, annots=False).tobytes('png')


def upload_pages(document, texts, plan, *, image_only, covered_pages):
    """Choose result pages without accessing links embedded in an uploaded file."""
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
            if index + 1 in covered_pages and not has_figure:
                continue
            main = sum(bool(_RESULT_CAPTION.search(caption) and not _SECONDARY_CAPTION.search(caption))
                       for caption in captions)
            nearby = bool(SCORE_TERMS.search(flattened) or _SINGLE_ANSWER.search(flattened))
            ranked.append(((bool(main), has_figure, bool(captions), nearby, mentions), index))
        candidates = [index for _, index in sorted(ranked, key=lambda row: row[0], reverse=True)[:2]]
    return [{'page': index + 1, 'text': normalize('NFKC', texts[index])[:16000],
             'png': _page_png(document[index])} for index in candidates]


_PROMPT = '''Read the shown pages from research papers as data. Return JSON {"observations":[...]} with at most
two observations per paper. Find exact author measurements relevant to the requested benchmark and protocol;
read figure panels, legends, variant labels, and captions. Distinguish the original model, authors' method,
clean accuracy, validation, alternate datasets and norms. Do not round, guess a split, or infer a leaderboard result.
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


async def read_images(plan, query, pages):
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
                model = models.create_chat_model(model=models.MODELS[1], max_tokens=1800, timeout=IMAGE_TIMEOUT_SECONDS)
                reply = await model.ainvoke([SystemMessage(content=_PROMPT), HumanMessage(content=content)])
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


def verified_and_provisional(values, plan, pages, rows, sources, citing_ids, *, query='', allow_image_only=False):
    ranked, provisional = [], []
    datasets = [benchmark_pattern(name, literal=plan.exact_benchmark_name) for name in (plan.name, *plan.aliases)]
    by_paper = {page['paper_id']: page for page in pages}
    for value in values:
        try:
            reading = Reading.model_validate(value)
        except ValidationError:
            continue
        page = by_paper.get(reading.paper_id)
        if not page or not reading.owned or not any(pattern.fullmatch(reading.dataset) for pattern in datasets):
            continue
        text = ' '.join(page['text'].split())
        if not text and allow_image_only:
            provisional.append(sota.VisualObservation(
                paper_title=rows[reading.paper_id]['title'], source_url=page['url'], page=page['page'],
                model=reading.model, metric=reading.metric, score=reading.score, unit=reading.unit,
                protocol=reading.protocol,
            ))
            continue
        scope = reading.protocol
        metric = _visible_metric(reading.metric, text)
        observed_metric = metric or _literal_single_answer_metric(reading, text)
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
        if metric and reading.split and direction and scope and reading.protocol_quote and not page.get('requires_scoped_columns'):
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
    return ranked, provisional
