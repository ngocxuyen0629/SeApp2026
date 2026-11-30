"""Read small, paper-linked evaluation artifacts as data."""

import ast
import asyncio
import json
from decimal import Decimal
from pathlib import PurePosixPath
import re

from .benchmark_sota import _key
from .benchmark_text import fetch_benchmark_resource


_REPO = re.compile(r'https://github\.com/([A-Za-z0-9-]+/[A-Za-z0-9_][A-Za-z0-9_.-]*)')
_ROOT = 'https://raw.githubusercontent.com'
_ARTIFACT_BYTES = 128 * 1024
_RESULTS = 'evaluation_results.json'
_JOBS = 'submit_eval_jobs.py'
_ZERO_SHOT = 'configs/zero_shot_test_configs.json'
_SHELL = re.compile(r'\bbash\s+((?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\.sh)\b')


def repository_links(text, links):
    urls = [*links, *(match[0] for match in _REPO.finditer(text))]
    matches = []
    for url in urls:
        if match := _REPO.fullmatch(url.rstrip('/.,')):
            repository = match[1].removesuffix('.git')
            if repository not in matches:
                matches.append(repository)
    return matches


def _json_object(text):
    try:
        value = json.loads(text, parse_float=Decimal)
    except (TypeError, ValueError, RecursionError):
        return {}
    return value if isinstance(value, dict) else {}


def _job_configs(text):
    try:
        tree = ast.parse(text)
        for node in tree.body:
            if isinstance(node, ast.Assign) and any(
                isinstance(target, ast.Name) and target.id == 'configs' for target in node.targets
            ):
                configs = ast.literal_eval(node.value)
                return [item for item in configs if isinstance(item, dict)] if isinstance(configs, list) else []
    except (SyntaxError, ValueError, TypeError, RecursionError):
        pass
    return []


def _measurements(results, jobs, config, benchmark, urls):
    name = _key(benchmark)
    supported = {key: value for key, value in config.items() if
                 _key(key) == f'{name} test' and isinstance(value, dict)}
    for model, datasets in results.items():
        if not isinstance(datasets, dict):
            continue
        matching_jobs = [job for job in jobs if job.get('test-conf') == _ZERO_SHOT
                         and _key(PurePosixPath(str(job.get('output-dir', ''))).name) == _key(model)]
        if len(matching_jobs) != 1:
            continue
        size = str(matching_jobs[0].get('model-size', '')).lower()
        if not re.fullmatch(r'\d+(?:\.\d+)?[bm]', size):
            continue
        for key, values in datasets.items():
            setup = next((item for label, item in supported.items() if _key(label) == _key(key)), None)
            if not setup or not isinstance(values, dict):
                continue
            path = PurePosixPath(str(setup.get('test_path', '')))
            if (path.name != 'test.jsonl' or _key(path.parent.name) != name
                    or setup.get('n_shots', 0) != 0 or matching_jobs[0].get('prompt_format') == 'few_shot'
                    or setup.get('answer_extraction_fn') != 'extract_last_single_answer'):
                continue
            tasks = setup.get('tasks')
            if not isinstance(tasks, list):
                continue
            for mode, measurement in values.items():
                if mode not in ('cot', 'tool') or mode not in tasks or not isinstance(measurement, dict):
                    continue
                value, count = measurement.get('accuracy'), measurement.get('n_samples')
                if type(value) not in (int, Decimal) or not Decimal(value).is_finite():
                    continue
                if not 0 <= value <= 1 or type(count) is not int or count <= 0:
                    continue
                yield {'model': model, 'size': size, 'benchmark': benchmark, 'split': 'test', 'mode': mode,
                       'accuracy': str(value), 'shots': 0, 'sampling': 'single-answer',
                       'quote': f'{model} | {key} | {mode} | accuracy {value} | {count} samples | {path}',
                       'urls': urls}


async def read_author_evidence(client, repositories, benchmark):
    if client is None or not repositories:
        return {}
    repository = repositories[0]
    if not _REPO.fullmatch(f'https://github.com/{repository}'):
        return {}
    root = f'{_ROOT}/{repository}/HEAD/evaluation/'

    async def load(path):
        url = root + path

        async def exact_source(requested):
            return requested == url

        resource = await fetch_benchmark_resource(client, url, allow_request=exact_source, max_bytes=_ARTIFACT_BYTES)
        return resource[1].decode('utf-8', errors='replace') if resource else ''

    try:
        async with asyncio.timeout(8):
            instructions = await load('README.md')
            if not instructions:
                return {}
            if _RESULTS in instructions and _JOBS in instructions:
                report, jobs, config = await asyncio.gather(load(_RESULTS), load(_JOBS), load(_ZERO_SHOT))
                urls = [root + path for path in (_RESULTS, _JOBS, _ZERO_SHOT)]
                results = list(_measurements(_json_object(report), _job_configs(jobs), _json_object(config), benchmark, urls))
                return {'author_results': results[:12]}
            if match := _SHELL.search(instructions):
                script = await load(match[1])
                return {'author_setup': [
                    {'url': root + 'README.md', 'text': instructions[:1800]},
                    {'url': root + match[1], 'text': script[:1300]},
                ]} if script else {}
    except TimeoutError:
        pass
    return {}
