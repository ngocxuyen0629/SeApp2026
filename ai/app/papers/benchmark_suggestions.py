"""Identify dataset names printed in the uploaded PDF's result tables."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
import re
from time import monotonic

from pydantic import BaseModel, Field
import pymupdf

from .benchmark_evidence import (
    CELL_NUMBER, TABLE_CAPTION, _RESULT_TABLE, phrase_pattern, positioned_table_lines, read_caption_table,
    verification_dataset,
)
from .benchmark_text import benchmark_pattern
from .benchmark_upload import MAX_UPLOAD_PAGES, _CANONICAL_NAMES, _METRICS, canonical_benchmark_name

SUGGESTIONS_TIMEOUT_SECONDS = 10
_suggestion_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='m3-pdf-suggestions')
_MAX_SUGGESTIONS = 24
_METHOD_COLUMN = {'model', 'method', 'system', 'prompting', 'approach'}
_METRIC_NAMES = {'accuracy', 'acc', 'precision', 'recall', 'f1', 'auc', 'wer', 'cer', 'miou', 'iou', 'rmse', 'mae',
                 'mse', 'map', 'bleu', 'rouge', 'pcc', 'srcc', 'em', 'ndcg', 'fps'}
_NON_DATASET = _METHOD_COLUMN | _METRIC_NAMES | {
    'score', 'scores', 'train', 'test', 'valid', 'val', 'validation', 'development', 'dev', 'metrics',
    'average', 'avg', 'mean', 'overall', 'total', 'all', 'size', 'setting', 'top1', 'top5', 'cot', 'standard',
    'dataset', 'datasets', 'benchmark', 'benchmarks', 'parameters', 'params', 'flop', 'flops', 'english', 'chinese',
}
_DATASET_LABEL = r'[A-Za-z][A-Za-z0-9]{0,32}(?:[-_.][A-Za-z0-9]{1,12}){0,3}'
_EXPLICIT_DATASET = re.compile(rf'^(?P<name>{_DATASET_LABEL})\s+(?:dataset|benchmark)\b', re.I)
_TESTED_ON = re.compile(r'\b(?:on|across)\s+(?:the\s+)?(?P<datasets>.+)', re.I)
_SETUP_START = re.compile(r'\b(?:using|with|without|trained|pretrained|compared|after|before)\b', re.I)
_CAPTION_PREFIX = re.compile(r'^(?:Table|Tab\.)\s+\d+[a-z]?\s*[.:|]?\s*', re.I)
_NON_RESULT = re.compile(
    r'\b(?:ablations?|contamination|corpus statistics|dataset (?:summary|statistics)|training loss)\b', re.I,
)
_KNOWN_PATTERNS = tuple((name, benchmark_pattern('GSM 8K' if name == 'GSM8K' else name))
                        for name in _CANONICAL_NAMES)
_METRIC_PATTERN = phrase_pattern(_METRICS)


class BenchmarkSuggestion(BaseModel):
    benchmark: str
    page: int = Field(gt=0)


def _known_name(label):
    return next((name for name, pattern in _KNOWN_PATTERNS if pattern.fullmatch(label)), None)


def _dataset_label(label):
    return (len(label) > 1 and bool(re.fullmatch(_DATASET_LABEL, label)) and label.casefold() not in _NON_DATASET
            and any(char.isupper() or char.isdecimal() for char in label))


def _method_anchor(word, line):
    return word[4].casefold() in _METHOD_COLUMN and not any(
        other != word and other[5:7] == word[5:7] and other[4].casefold() not in {'size', 'name'}
        and max(other[0] - word[2], word[0] - other[2]) < 10 for other in line
    )


def _caption_names(page, caption, captions):
    label = _CAPTION_PREFIX.sub('', ' '.join(caption[4].split())).split('. ', 1)[0]
    clause = _TESTED_ON.search(_SETUP_START.split(label, maxsplit=1)[0])
    names = []
    for name, pattern in _KNOWN_PATTERNS:
        match = pattern.match(label) or (pattern.search(clause['datasets']) if clause else None)
        if match and (name != 'MATH' or match.group().isupper()):
            if not re.match(r'(?:-\w|\+)', match.string[match.end():]):
                names.append(name)
    if clause and (explicit := _EXPLICIT_DATASET.match(clause['datasets'])) and _dataset_label(explicit['name']):
        names.append(explicit['name'])
    return [name for name in names if (table := read_caption_table(
        page, caption, captions, verification_dataset(name), _METRIC_PATTERN, row_gap=24,
    )) and any(CELL_NUMBER.fullmatch(cell) for row in table['rows'][1:] for cell in row[1:])]


def _column_names(lines, captions, result_captions):
    names = []
    for index, (y, words) in enumerate(lines):
        heading_lines = [line for header_y, line in lines[max(0, index - 2):index + 1] if y - header_y < 24]
        anchors = [word[0] for line in heading_lines for word in line if _method_anchor(word, line)]
        if not anchors:
            continue
        headers = [word for word in words if word[0] > min(anchors) + 30 and _dataset_label(word[4])]
        if not headers:
            continue
        caption = min(captions, key=lambda block: min(abs(block[1] - y), abs(block[3] - y)))
        if caption not in result_captions or min(abs(caption[1] - y), abs(caption[3] - y)) > 560:
            continue
        known = any(_known_name(word[4]) for word in headers)
        benchmark_context = known or any(word[4].casefold() in {'benchmark', 'benchmarks', 'datasets'}
                                         for line in heading_lines for word in line)
        if not benchmark_context:
            continue
        limit = min(y + 175, caption[1]) if y < caption[1] else y + 175
        measurements = [word for row_y, line in lines[index + 1:] if row_y < limit
                        for word in line if CELL_NUMBER.fullmatch(word[4])]
        for left, _, right, _, label, *_ in headers:
            if not _known_name(label) and any(
                abs(other[0] - left) <= 12 and _dataset_label(other[4])
                for row_y, line in lines[index + 1:] if row_y - y < 15 for other in line
            ):
                continue
            if any(left - 8 <= number[0] <= right + 8 for number in measurements):
                names.append(_known_name(label) or label)
    return names


def _find_suggestions(pdf, deadline):
    if monotonic() >= deadline:
        raise TimeoutError
    result = {}
    with pymupdf.open(stream=pdf, filetype='pdf') as document:
        if document.needs_pass or not len(document):
            raise ValueError('PDF is encrypted or cannot be read')
        if len(document) > MAX_UPLOAD_PAGES:
            raise OverflowError('PDF exceeds the page limit')
        for page in document:
            if monotonic() >= deadline:
                raise TimeoutError
            captions = [block for block in page.get_text('blocks') if TABLE_CAPTION.match(block[4].strip())]
            result_captions = [caption for caption in captions if _RESULT_TABLE.search(caption[4])
                               and not _NON_RESULT.search(caption[4])]
            if not result_captions:
                continue
            names = _column_names(positioned_table_lines(page), captions, result_captions)
            for caption in result_captions:
                names.extend(_caption_names(page, caption, captions))
            for name in names:
                benchmark = canonical_benchmark_name(name)
                key = benchmark.casefold()
                result.setdefault(key, BenchmarkSuggestion(benchmark=benchmark, page=page.number + 1))
                if len(result) >= _MAX_SUGGESTIONS:
                    return list(result.values())
    return list(result.values())


async def suggest_benchmarks(pdf: bytes) -> list[BenchmarkSuggestion]:
    deadline = monotonic() + SUGGESTIONS_TIMEOUT_SECONDS
    async with asyncio.timeout(SUGGESTIONS_TIMEOUT_SECONDS):
        return await asyncio.get_running_loop().run_in_executor(_suggestion_pool, _find_suggestions, pdf, deadline)
