import asyncio

import httpx
import pytest

from app.papers import benchmark_author_evidence as author
from app.papers import benchmark_text


@pytest.mark.parametrize(('test_path', 'answer_extraction', 'expected'), [
    ('datasets/benchmark-x/test.jsonl', 'extract_last_single_answer', True),
    ('datasets/benchmark-x/validation.jsonl', 'extract_last_single_answer', False),
    ('datasets/benchmark-y/test.jsonl', 'extract_last_single_answer', False),
    ('datasets/benchmark-x/test.jsonl', 'extract_majority_vote', False),
])
def test_reads_linked_results_only_when_config_covers_the_test(monkeypatch, test_path, answer_extraction, expected):
    monkeypatch.setattr(benchmark_text, '_is_public_http_url', lambda _: True)
    visited = []

    def respond(request):
        visited.append(str(request.url))
        assert request.url.host == 'raw.githubusercontent.com'
        assert request.url.path.startswith('/owner/atlas/HEAD/evaluation/')
        if request.url.path.endswith('/README.md'):
            return httpx.Response(200, text='Run submit_eval_jobs.py to reproduce evaluation_results.json.')
        if request.url.path.endswith('/evaluation_results.json'):
            return httpx.Response(200, json={'Atlas-RL': {'benchmark-x-test': {
                'cot': {'accuracy': 0.912, 'n_samples': 1000},
            }}})
        if request.url.path.endswith('/submit_eval_jobs.py'):
            return httpx.Response(200, text=(
                "configs = [{'output-dir': 'outputs/Atlas-RL', 'model-size': '7b', "
                "'test-conf': 'configs/zero_shot_test_configs.json'}]\nraise RuntimeError('data only')"
            ))
        assert request.url.path.endswith('/zero_shot_test_configs.json')
        return httpx.Response(200, json={'benchmark-x-test': {
            'test_path': test_path, 'tasks': ['cot'], 'answer_extraction_fn': answer_extraction,
        }})

    async def load():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await author.read_author_evidence(client, ['owner/atlas'], 'Benchmark X')

    output = asyncio.run(load())
    assert len(visited) == 4
    assert bool(output['author_results']) is expected
    if expected:
        proof, = output['author_results']
        assert (proof['accuracy'], proof['split'], proof['shots'], proof['mode']) == ('0.912', 'test', 0, 'cot')
        assert len(proof['urls']) == 3


def test_extracts_only_supported_github_repository_roots():
    assert author.repository_links(
        'Project: https://github.com/author/atlas. Results: https://github.com/author/atlas/blob/main/a.json',
        ['https://github.com/real-owner/paper/', 'https://github.com/owner/..', 'https://elsewhere.example/a'],
    ) == ['real-owner/paper', 'author/atlas']
