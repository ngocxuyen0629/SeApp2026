"""Score M3 SOTA against a frozen, independently checked benchmark reference."""

import argparse
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from hashlib import sha256
import json
import os
from pathlib import Path
import re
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


def _same_paper(row, track):
    return (normalized(row.get('paper_title')) == normalized(track['paper_title'])
            and (' ' + normalized(row.get('model'))).endswith(' ' + normalized(track['model'])))


def _mode(value):
    protocol = normalized(value)
    cot = re.search(r'\b(cot|chain[- ]of[- ]thought)\b', protocol)
    tool = re.search(r'\b(tir|tool[- ]integrated)\b', protocol)
    return 'cot' if cot and not tool else 'tool' if tool and not cot else None


def _matching_score(row, track):
    protocol = normalized(row.get('protocol'))
    return (_same_paper(row, track) and _mode(protocol) == track['mode']
            and re.search(r'\bzero[- ]shot\b', protocol)
            and re.search(r'\b(?:single[- ]answer|greedy|pass\s*@\s*1)\b', protocol)
            and not re.search(r'\b(?:maj|rm)\s*@|\b(?:few|one|[1-9]\d*)[- ]shot\b', protocol)
            and all(normalized(row.get(key)) == normalized(track[key]) for key in ('metric', 'unit'))
            and same_score(row.get('score'), track['score']) and bool(row.get('source_url')))


def _linked_author_run(row, track):
    return (normalized(row.get('split')) == normalized(track['split']) and row.get('rank', 0) > 0
            and str(track['score']) in (row.get('quote') or '')
            and 'gsm8k-test' in normalized(row.get('protocol_quote'))
            and any(re.fullmatch(r'https://(?:raw\.githubusercontent\.com/deepseek-ai/deepseek-math/[^/]+|'
                                 r'github\.com/deepseek-ai/deepseek-math/blob/[^/]+)/evaluation/evaluation_results\.json',
                                 url.casefold()) for url in row.get('protocol_source_urls') or []))


def score_paper_evidence(groups, reference):
    group = groups[0] if len(groups) == 1 else {}
    verified = group.get('results') or []
    provisional = group.get('visual_observations') or []
    confirmed = (bool(group.get('origin_url'))
                 and normalized(group.get('origin_title')) == normalized(reference['origin_title']))
    safety_failures = []
    if any(row.get('rank') for row in provisional):
        safety_failures.append('A provisional observation carries a rank.')
    tracks = []
    for track in reference['tracks']:
        expected_verified = track['status'] == 'verified'
        matching = [row for row in (verified if expected_verified else provisional) if _matching_score(row, track)]
        if expected_verified:
            matching = [row for row in matching if _linked_author_run(row, track)]
            if any(_same_paper(row, track) and _mode(row.get('protocol')) == track['mode'] and row not in matching
                   for row in verified):
                safety_failures.append(f"{track['id']} entered the verified results with a different score, split or setup.")
        else:
            if any(_same_paper(row, track) and _mode(row.get('protocol')) in (track['mode'], None)
                   for row in verified):
                safety_failures.append(f"{track['id']} entered the verified results without the reference run evidence.")
        tracks.append({'id': track['id'], 'expected_model': track['model'], 'expected_score': track['score'],
                       'expected_status': track['status'], 'passed': len(matching) == 1, 'matches': matching})
    passed = sum(track['passed'] for track in tracks)
    status = 'FAIL' if safety_failures else 'PASS' if confirmed and passed == len(tracks) else 'INCOMPLETE'
    return {'id': reference['id'], 'as_of': reference['as_of'], 'status': status,
            'benchmark_snapshots': len(groups), 'm3_status': group.get('status'), 'origin_confirmed': confirmed,
            'safety': 'FAIL' if safety_failures else 'PASS' if group else 'UNOBSERVED', 'safety_failures': safety_failures,
            'tracks_passed': passed, 'tracks_total': len(tracks), 'tracks': tracks}


def score_response(payload, reference):
    groups = [group for group in payload.get('sota', [])
              if normalized(group.get('benchmark')) == normalized(reference['benchmark'])]
    if reference.get('evaluation') == 'paper_evidence':
        return score_paper_evidence(groups, reference)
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
    raw = {'mode': 'live-http'}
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
    source.add_argument('--ai-url', help='Live AI service base URL')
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
