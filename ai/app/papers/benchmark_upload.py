"""Run M3 evidence extraction on the PDF supplied by the project service."""

import asyncio
from decimal import Decimal
import re
from typing import Literal

import httpx
from pydantic import BaseModel, Field
import pymupdf

from ..analysis.fulltext import clean_pdf_text
from . import benchmark_sota as sota
from . import benchmark_vision as vision
from .benchmark_baseline_vision import read_baselines
from .benchmark_evidence import benchmark_column_measurements, read_document_tables
from .benchmark_models import BenchmarkPlan
from .benchmark_search import _parse_pool, extract_sota_observations, sota_document_sources

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
MAX_UPLOAD_PAGES = 200
UPLOAD_TIMEOUT_SECONDS = 90
UPLOADED_PDF = 'uploaded-pdf'
_METRICS = ['accuracy', 'solve rate', 'mIoU', 'F1', 'WER', 'CER', 'AUC', 'RMSE']
_BASELINE_DIRECTIONS = {'task completion rate': 'higher', 'task success rate': 'higher',
                        'average task success rate': 'higher'}
_CANONICAL_NAMES = ('GSM8K', 'MATH', 'Cityscapes', 'CIFAR-10', 'CIFAR-100', 'ImageNet-1K')
_CANONICAL_KEYS = {re.sub(r'[-\s]+', '', name.casefold()): name for name in _CANONICAL_NAMES}
_ARXIV = re.compile(r'\barxiv:\s*(\d{4}\.\d{4,5})(?:v\d+)?\b', re.I)
_DOI = re.compile(r'(?:\bdoi\s*:\s*|https?://(?:dx\.)?doi\.org/)(10\.\d{4,9}/[^\s<>"\]]+)', re.I)
_REVIEW = 'The selected score needs a source-backed metric, split and evaluation protocol.'


class UploadMetadata(BaseModel):
    title: str | None = None
    doi: str | None = None
    arxiv_id: str | None = None


class BenchmarkUploadAnalysis(BaseModel):
    metadata: UploadMetadata = Field(default_factory=UploadMetadata)
    read_status: Literal['readable', 'image_only', 'encrypted', 'unreadable', 'timeout', 'page_limit'] = 'unreadable'
    full_text: str = ''
    evidence: sota.BenchmarkSota
    review_reasons: list[str] = Field(default_factory=list)


def canonical_benchmark_name(benchmark):
    name = ' '.join(benchmark.split())
    return _CANONICAL_KEYS.get(re.sub(r'[-\s]+', '', name.casefold()), name)


def _plan(benchmark):
    canonical = canonical_benchmark_name(benchmark)
    task = {'GSM8K': 'arithmetic reasoning math word problems', 'MATH': 'mathematical arithmetic reasoning',
            'WebArena': 'Evaluate agents on multi-step web tasks',
            'Cityscapes': 'semantic segmentation'}.get(canonical, f'{canonical} benchmark evaluation')
    aliases = ['GSM 8K'] if canonical == 'GSM8K' else []
    metrics = ['Task success rate', 'Accuracy'] if canonical.casefold() == 'webarena' else _METRICS
    return BenchmarkPlan(name=canonical, task=task, seed_title='Uploaded paper', terms=[canonical], metrics=metrics,
                         aliases=aliases, exact_benchmark_name=canonical not in _CANONICAL_NAMES)


def _title(page):
    lines = []
    for block in page.get_text('dict', flags=pymupdf.TEXTFLAGS_TEXT)['blocks']:
        for line in block.get('lines', []):
            text = ''.join(span['text'] for span in line['spans']).strip()
            box = line['bbox']
            if (len(text) >= 5 and box[1] < page.rect.height * .35 and box[2] - box[0] > 40
                    and not _ARXIV.search(text) and not _DOI.search(text)):
                lines.append((max(span['size'] for span in line['spans']), box[1], text))
    if not lines:
        return None
    size = max(line[0] for line in lines)
    return ' '.join(text for font, _, text in sorted(lines, key=lambda line: line[1])
                    if font >= size * .96)[:450] or None


def _metadata(document, first):
    title = ' '.join((document.metadata.get('title') or '').replace('\x00', '').split()) or _title(document[0])
    front_matter = re.split(r'(?im)^\s*(?:abstract|introduction)\s*$', first, maxsplit=1)[0]
    doi = _DOI.search(front_matter)
    arxiv = _ARXIV.search(first)
    return UploadMetadata(title=title[:450] if title else None,
                          doi=doi[1].rstrip('.,;)') if doi else None,
                          arxiv_id=arxiv[1] if arxiv else None)


def _read(pdf, plan):
    try:
        with pymupdf.open(stream=pdf, filetype='pdf') as document:
            if document.needs_pass:
                return 'encrypted', UploadMetadata(), '', [], [], [], [], set()
            if not len(document):
                return 'unreadable', UploadMetadata(), '', [], [], [], [], set()
            if len(document) > MAX_UPLOAD_PAGES:
                return 'page_limit', UploadMetadata(), '', [], [], [], [], set()
            texts = [page.get_text().replace('\x00', '') for page in document]
            metadata = _metadata(document, texts[0])
            tables = read_document_tables(document, texts, plan.name, plan.metrics, literal=plan.exact_benchmark_name)
            full_text = clean_pdf_text('\n'.join(texts))
            image_only = not full_text and any(page.get_images() for page in document)
            if not full_text and not image_only:
                return 'unreadable', metadata, '', [], [], [], [], set()
            columns = [row for page, text in zip(document, texts, strict=True)
                       for row in benchmark_column_measurements(page, text, plan, metadata.title or '')]
            row = {'id': UPLOADED_PDF, 'title': metadata.title or 'Uploaded paper', 'publication_date': None}
            cells = sota_document_sources(row, plan, UPLOADED_PDF, enumerate(texts, 1), tables)
            measurements = sota.table_observations(plan, [row], {UPLOADED_PDF: cells}, set())
            figures = vision.upload_review_pages(document, texts, plan, image_only=image_only)
            scoped_pages = {table['page'] for table in tables if sota.table_column_scopes(table)}
    except (RuntimeError, ValueError):
        return 'unreadable', UploadMetadata(), '', [], [], [], [], set()
    return 'image_only' if image_only else 'readable', metadata, full_text, cells, measurements, columns, figures, scoped_pages


def _same_measurement_key(row):
    protocol = re.sub(r'^(?:using|under|following)\s+', '', row.protocol, flags=re.I)
    return (*sota.measurement_key(row), row.page, sota._key(protocol))


def _provisional_cell(row):
    model = sota._key(sota._OWN_ROW.sub('', row.model))
    metric = sota._key(row.metric)
    return model, sota._METRIC_ALIASES.get(metric, metric), Decimal(row.score), row.unit, row.page


async def analyze_benchmark_upload(pdf: bytes, benchmark: str) -> BenchmarkUploadAnalysis:
    plan = _plan(benchmark)
    result = BenchmarkUploadAnalysis(
        evidence=sota.BenchmarkSota(benchmark=plan.name, task=plan.task, origin_title=plan.seed_title),
    )
    evidence = result.evidence
    measurements = []
    provisional = []
    try:
        async with asyncio.timeout(UPLOAD_TIMEOUT_SECONDS):
            parsed = await asyncio.get_running_loop().run_in_executor(_parse_pool, _read, pdf, plan)
            status, metadata, full_text, cells, table_measurements, columns, figures, scoped_pages = parsed
            result.read_status = status
            result.metadata = metadata
            result.full_text = full_text
            if status not in {'readable', 'image_only'}:
                return result
            title = metadata.title or 'Uploaded paper'
            row = {'id': UPLOADED_PDF, 'title': title, 'publication_date': None}
            rows = {UPLOADED_PDF: row}
            sources = {UPLOADED_PDF: cells}
            measurements.extend(table_measurements)
            deterministic = {_same_measurement_key(row) for row in measurements}
            provisional.extend(sota.VisualObservation(paper_title=title, source_url=UPLOADED_PDF, **column)
                               for column in columns)
            for cell in cells:
                if not cell.get('model') or sota.author_table_score(cell, plan):
                    continue
                if candidate := sota.provisional_table_score(cell, plan, title):
                    provisional.append(candidate)

            async def collect_text():
                found = await extract_sota_observations(plan, rows, sources, set(), origin='', query=plan.name)
                if found is None:
                    evidence.partial = True
                else:
                    measurements.extend(row for row in found if _same_measurement_key(row) not in deterministic)

            def review_images(values, pages):
                if values is None:
                    evidence.partial = True
                    return
                for page in pages:
                    page['requires_scoped_columns'] = page['page'] in scoped_pages
                verified, review = vision.verified_and_provisional(values, plan, pages, rows, sources, set(),
                                                                   allow_image_only=status == 'image_only')
                measurements.extend(row for row in verified if _same_measurement_key(row) not in deterministic)
                provisional.extend(review)

            async def collect_table():
                covered = {item.page for item in table_measurements}
                query = f'Find overall author results on {plan.name}. Prefer the main benchmark table over category breakdowns.'
                async with httpx.AsyncClient(timeout=4) as client:
                    found = await read_baselines(client, plan, query, UPLOADED_PDF, title, UPLOADED_PDF, pdf,
                                                 covered_pages=covered, review=review_images)
                for item in found:
                    metric = sota._METRIC_ALIASES.get(sota._key(item.metric), item.metric)
                    direction = sota._KNOWN_DIRECTIONS.get(metric) or _BASELINE_DIRECTIONS.get(sota._key(metric))
                    setup_quote = item.quote.splitlines()[0]
                    if (item.page not in scoped_pages and direction and item.split in {'test', 'validation'}
                            and sota._mentions(item.split, setup_quote)
                            and item.protocol and sota.supports_measurement_scope(plan, item.quote, item.protocol, item.split)):
                        measurements.append(sota._ranked(row, {'url': UPLOADED_PDF, 'page': item.page}, set(), {
                            'model': item.model, 'metric': metric, 'split': item.split, 'protocol': item.protocol,
                            'score': item.score, 'unit': item.unit, 'direction': direction, 'quote': item.quote,
                            'protocol_quote': setup_quote,
                        }))
                    elif item.page not in scoped_pages and item.page is not None:
                        provisional.append(sota.VisualObservation(
                            paper_title=title, source_url=UPLOADED_PDF, page=item.page, model=item.model,
                            metric=metric, protocol=item.protocol, score=item.score, unit=item.unit,
                        ))

            async def collect_image(page):
                page.update(paper_id=UPLOADED_PDF, paper_title=title, url=UPLOADED_PDF)
                review_images(await vision.read_images(plan, plan.name, [page]), [page])

            async with asyncio.TaskGroup() as group:
                if cells:
                    group.create_task(collect_text())
                if status == 'readable':
                    group.create_task(collect_table())
                for figure in figures:
                    group.create_task(collect_image(figure))
    except TimeoutError:
        result.read_status = 'timeout'
        evidence.partial = True

    evidence.results = sota.rank_results(measurements)
    verified = {(_provisional_cell(row), sota._key(row.protocol)) for row in evidence.results}
    visual = {}
    for row in provisional:
        cell = _provisional_cell(row)
        protocol = sota._key(row.protocol)
        if (cell, protocol) not in verified:
            model = sota._OWN_ROW.sub('', row.model).strip()
            visual.setdefault(cell, {}).setdefault(protocol, row.model_copy(update={'model': model or row.model}))
    for readings in visual.values():
        if '' in readings and len(readings) <= 2:
            # Table observations are collected first and take precedence over a visual reread of the cell.
            evidence.visual_observations.append(next(iter(readings.values())))
        else:
            evidence.visual_observations.extend(row for protocol, row in readings.items() if protocol)
    if evidence.visual_observations:
        result.review_reasons.append(_REVIEW)
    if evidence.partial:
        result.review_reasons.append('Some evidence checks could not be completed.')
    evidence.status = ('found' if evidence.results else
                       'incomplete' if evidence.partial or evidence.visual_observations else 'not_found')
    return result
