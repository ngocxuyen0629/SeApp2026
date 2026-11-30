"""Score M3 SOTA against a frozen, independently checked benchmark reference."""

import argparse
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from hashlib import sha256
import json
import os
from pathlib import Path
from time import perf_counter


EVALS = Path(__file__).resolve().parent
SCOPE = ('metric', 'split', 'unit')


def normalized(value):
    return ' '.join(str(value or '').casefold().split())


def same_score(value, expected):
    try:
        return Decimal(str(value)) == Decimal(expected)
    except InvalidOperation:
        return False


def score_response(payload, reference):
    groups = [group for group in payload.get('sota', [])
              if normalized(group.get('benchmark')) == normalized(reference['benchmark'])]
    group = groups[0] if len(groups) == 1 else {}
    tracks = []
    for track in reference['tracks']:
        leaders = [row for row in group.get('results', [])
                   if row.get('rank') == 1 and normalized(row.get('protocol')) == normalized(track['protocol'])
                   and all(normalized(row.get(key)) == normalized(reference[key]) for key in SCOPE)]
        failures = []
        if len(leaders) != 1:
            failures.append(f'Expected one rank 1 in this protocol and scope; got {len(leaders)}.')
        else:
            row = leaders[0]
            for key in ('model', 'paper_title', 'quote', 'protocol_quote'):
                if normalized(row.get(key)) != normalized(track[key]):
                    failures.append(f'{key} differs from the official reference.')
            if row.get('source_url') != track['source_url']:
                failures.append('source_url differs from the official submission page.')
            if normalized(row.get('direction')) != normalized(reference['direction']):
                failures.append('direction differs from the reference metric.')
            if not same_score(row.get('score'), track['score']):
                failures.append('score differs from the exact official score.')
        tracks.append({'id': track['id'], 'expected_model': track['model'], 'expected_score': track['score'],
                       'passed': not failures, 'failures': failures, 'actual_rank_one': leaders})

    passed = sum(track['passed'] for track in tracks)
    status = 'FAIL'
    if group.get('status') == 'incomplete' or group.get('partial'):
        status = 'INCOMPLETE'
    elif group.get('status') == 'found' and passed == len(tracks):
        status = 'PASS'
    return {'id': reference['id'], 'as_of': reference['as_of'], 'status': status,
            'benchmark_snapshots': len(groups), 'm3_status': group.get('status'),
            'tracks_passed': passed, 'tracks_total': len(tracks), 'tracks': tracks}


def score_report(raw, reference):
    result = score_response(raw.get('response', raw), reference)
    if raw.get('transport_error'):
        result.update(status='BLOCKED', blocker=raw['transport_error'])
    elif raw.get('http_status', 200) != 200:
        result.update(status='BLOCKED', blocker=f"HTTP {raw['http_status']}")
    elif not result['benchmark_snapshots']:
        index = [row for row in raw.get('requests', []) if row.get('provider') == 'Semantic Scholar']
        if index and all(row.get('status') == 429 for row in index):
            result.update(status='BLOCKED', blocker='All Semantic Scholar requests returned HTTP 429.')
        elif any(row.get('status') == 429 for row in raw.get('requests', []) if row.get('provider') == 'Clef'):
            result.update(status='BLOCKED', blocker='Clef returned HTTP 429 before obtaining a benchmark snapshot.')
        elif raw.get('gateway') and all(row.get('status') != 'success' for row in raw['gateway']):
            result.update(status='BLOCKED', blocker='All observed gateway calls failed before obtaining a benchmark snapshot.')
    return result


def request_m3(base_url, request, key):
    import httpx

    started = perf_counter()
    raw = {'mode': 'sandbox-http'}
    try:
        response = httpx.post(f'{base_url.rstrip("/")}/api/v1/papers/benchmark-search', json=request,
                              headers={'X-Service-Key': key}, timeout=265)
        raw['http_status'] = response.status_code
        if response.is_success:
            raw['response'] = response.json()
    except (httpx.HTTPError, ValueError) as error:
        raw['transport_error'] = type(error).__name__
    raw['seconds'] = round(perf_counter() - started, 3)
    return raw


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference', type=Path, default=EVALS / 'data/m3-sota-cityscapes.json')
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--response', type=Path, help='M3 response JSON or recorded live run')
    source.add_argument('--ai-url', help='Live AI sandbox base URL')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    reference_bytes = args.reference.read_bytes()
    reference = json.loads(reference_bytes)
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    dest = args.output or EVALS / 'results' / f"{reference['id'].lower()}-score-{stamp}.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    response_file = args.response
    if args.ai_url:
        from dotenv import dotenv_values

        config = dotenv_values(EVALS.parents[1] / '.env', encoding='utf-8-sig')
        key = os.environ.get('CLARIFICATION_SERVICE_KEY') or config.get('CLARIFICATION_SERVICE_KEY')
        if not key:
            parser.error('CLARIFICATION_SERVICE_KEY is required for a live run')
        raw = request_m3(args.ai_url, reference['request'], key)
        response_file = dest.with_suffix('.response.json')
        response_file.write_text(json.dumps(raw, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    else:
        raw = json.loads(response_file.read_text(encoding='utf-8-sig'))
    report = score_report(raw, reference)
    report.update(reference_sha256=sha256(reference_bytes).hexdigest(), response_file=response_file.name,
                  run_mode=raw.get('mode'), seconds=raw.get('seconds'))
    dest.write_text(json.dumps(report, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    print(f"{report['status']} {report['tracks_passed']}/{report['tracks_total']} tracks. {dest}")
    return 0 if report['status'] == 'PASS' else 1


if __name__ == '__main__':
    raise SystemExit(main())
