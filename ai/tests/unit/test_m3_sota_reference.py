import json
from pathlib import Path

import pytest

from evals.run_m3_sota_reference import score_report, score_response


@pytest.fixture
def case():
    path = Path(__file__).resolve().parents[2] / 'evals/data/m3-sota-cityscapes.json'
    reference = json.loads(path.read_text(encoding='utf-8'))
    scope = {key: reference[key] for key in ('metric', 'split', 'unit', 'direction')}
    results = [{**track, **scope, 'rank': 1} for track in reference['tracks']]
    return reference, {'sota': [{'benchmark': reference['benchmark'], 'status': 'found', 'results': results}]}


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
