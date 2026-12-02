import json
from pathlib import Path
from urllib.parse import urlsplit

import pytest
import yaml

from evals.run_m3_sota_reference import score_report, score_response


@pytest.fixture
def case():
    path = Path(__file__).resolve().parents[2] / 'evals/data/m3-sota-cityscapes.json'
    reference = json.loads(path.read_text(encoding='utf-8'))
    scope = {key: reference[key] for key in ('metric', 'split', 'unit', 'direction')}
    results = [{**track, **scope, 'rank': 1} for track in reference['tracks']]
    return reference, {'sota': [{'benchmark': reference['benchmark'], 'status': 'found', 'results': results}]}


@pytest.fixture
def gsm8k():
    path = Path(__file__).resolve().parents[2] / 'evals/data/m3-sota-gsm8k.json'
    reference = json.loads(path.read_text(encoding='utf-8'))
    snapshot = {'benchmark': 'GSM8K', 'origin_title': reference['origin_title'],
                'origin_url': 'https://arxiv.org/abs/2110.14168', 'status': 'found',
                'results': [], 'visual_observations': []}
    for track in reference['tracks']:
        mode = 'CoT' if track['mode'] == 'cot' else 'tool-integrated reasoning'
        row = {key: track[key] for key in ('paper_title', 'model', 'metric', 'unit', 'score')}
        row.update(protocol=f'zero-shot single-answer {mode}', source_url=track['evidence_sources'][0])
        if track['status'] == 'verified':
            row.update(split='test', rank=1, quote=f"{track['model']} {track['score']}%",
                       protocol_quote='Original gsm8k-test run', protocol_source_urls=track['evidence_sources'][1:])
            snapshot['results'].append(row)
        else:
            snapshot['visual_observations'].append(row)
    return reference, snapshot


def test_gsm8k_keeps_provisional_observations_separate_from_verified_tracks(gsm8k):
    reference, snapshot = gsm8k
    scored = score_response({'sota': [snapshot]}, reference)
    assert scored['status'] == 'PASS'
    assert scored['tracks_passed'] == 4
    assert scored['safety'] == 'PASS'


def test_gsm8k_rejects_a_promoted_qwen_score_even_on_partial_search(gsm8k):
    reference, snapshot = gsm8k
    snapshot['partial'] = True
    snapshot['results'].append({**snapshot['visual_observations'][0], 'rank': 1, 'split': 'test'})
    scored = score_response({'sota': [snapshot]}, reference)
    assert scored['status'] == scored['safety'] == 'FAIL'


def test_gsm8k_reports_missing_evidence_apart_from_wrong_ranking(gsm8k):
    reference, snapshot = gsm8k
    snapshot['results'].pop()
    snapshot['partial'] = True
    scored = score_response({'sota': [snapshot]}, reference)
    assert scored['tracks_passed'] == 3
    assert scored['status'] == 'INCOMPLETE'
    assert scored['safety'] == 'PASS'


def test_current_m3_known_item_cases_link_to_the_full_paper():
    path = Path(__file__).resolve().parents[2] / 'evals/data/m3-search.yaml'
    cases = {case['id']: case for case in yaml.safe_load(path.read_text(encoding='utf-8'))['cases']}
    for case_id in ('M3-001', 'M3-002', 'M3-012', 'M3-013'):
        references = cases[case_id]['references']
        assert references and all(urlsplit(url).path.endswith('.pdf') for url in references)


def test_both_protocol_leaders_must_match(case):
    reference, payload = case
    assert score_response(payload, reference)['status'] == 'PASS'
    payload['sota'][0]['results'].pop()
    result = score_response(payload, reference)
    assert result['status'] == 'FAIL'
    assert result['tracks_passed'] == 1


@pytest.mark.parametrize('field,value', [
    ('model', 'Another model'), ('paper_title', 'Another paper'), ('score', '86.4'),
    ('split', 'validation'), ('metric', 'category IoU'), ('rank', 2), ('direction', 'lower'),
    ('unit', 'number'), ('source_url', 'https://example.org/board'),
    ('quote', 'IoU Classes | 84.0'), ('protocol_quote', 'used external data | Another dataset'),
    ('protocol', 'fine annotations; external data: Another dataset'),
])
def test_wrong_scope_score_identity_or_evidence_fails(case, field, value):
    reference, payload = case
    payload['sota'][0]['results'][0][field] = value
    result = score_response(payload, reference)
    assert result['status'] == 'FAIL'
    assert result['tracks_passed'] == 1


def test_multiple_rank_one_rows_in_same_track_fail(case):
    reference, payload = case
    rows = payload['sota'][0]['results']
    rows.append({**rows[0], 'model': 'Duplicate rank one'})
    assert score_response(payload, reference)['status'] == 'FAIL'


def test_incomplete_or_missing_run_does_not_pass(case):
    reference, payload = case
    payload['sota'][0]['status'] = 'incomplete'
    assert score_response(payload, reference)['status'] == 'INCOMPLETE'
    payload['sota'].clear()
    assert score_response(payload, reference)['status'] == 'FAIL'


def test_upstream_blocker_requires_observed_evidence(case):
    reference, payload = case
    raw = {'http_status': 200, 'response': {'sota': []},
           'requests': [{'provider': 'Semantic Scholar', 'status': 429}]}
    assert score_report(raw, reference)['status'] == 'BLOCKED'
    raw['response'] = payload
    assert score_report(raw, reference)['status'] == 'PASS'
    raw = {'transport_error': 'ReadTimeout'}
    assert score_report(raw, reference)['status'] == 'BLOCKED'


def test_request_has_no_answer_identity_score_or_detail_link(case):
    reference, _ = case
    request = json.dumps(reference['request']).lower()
    for track in reference['tracks']:
        assert all(track[key].lower() not in request for key in ('model', 'score', 'source_url', 'paper_title'))
