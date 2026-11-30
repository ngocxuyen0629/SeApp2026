"""Paper-linked test scores from supported official benchmark leaderboards."""

from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from html.parser import HTMLParser
import json
import re
from urllib.parse import quote, urlsplit

from . import benchmark_arxiv as arxiv
from . import benchmark_sota as sota
from .benchmark_rank import title_key
from .benchmark_text import benchmark_pattern, fetch_benchmark_resource


BOARD = 'https://www.cityscapes-dataset.com/benchmark-table/?challengeID=pixellevel'
DETAILS = 'https://www.cityscapes-dataset.com/method-details/?submissionID='
ROBUSTBENCH = 'https://robustbench.github.io/cifar10/Linf.html'
ROBUST_ORIGIN = 'RobustBench: a standardized adversarial robustness benchmark'
ROBUST_METRICS = ('AutoAttack robust accuracy', 'Best known robust accuracy')
ROBUST_PROTOCOL = 'RobustBench CIFAR-10 test, untargeted Linf at epsilon 8/255'


def profile_scope(profile):
    return ' '.join((profile.get('query', ''), profile.get('originalIdea', ''),
                     json.dumps(profile.get('fields', {}), ensure_ascii=False)))


def requests_submission_dates(profile):
    scope = profile_scope(profile)
    return bool(re.search(r'\b(?:leaderboard|bảng xếp hạng)\b', scope, re.I)
                and re.search(r'\b(?:submission (?:date|month|year)s?|(?:ngày|tháng|năm) nộp)\b', scope, re.I))


def requested(plan, profile):
    if title_key(plan.name) != 'cityscapes' or not re.search(r'\bsemantic (?:segmentation|labeling)\b', plan.task, re.I):
        return False
    scope = profile_scope(profile)
    if re.search(r'\b(?:only|without|exclude|excluding|zero[- ]shot|single[- ]scale|no external)\b', scope, re.I):
        return False
    return bool(re.search(r'\btest\b', scope, re.I) and not re.search(r'\b(?:validation|val split)\b', scope, re.I)
                and re.search(r'\b(?:mIoU|class IoU|mean intersection.over.union)\b', scope, re.I))


def robustbench_metrics(profile):
    scope = profile_scope(profile).casefold()
    if not benchmark_pattern('CIFAR-10').search(scope) or not re.search(r'\b8\s*/\s*255\b', scope):
        return ()
    if not all(term in scope for term in ('robustbench', 'leaderboard', 'test', 'untargeted')):
        return ()
    if not re.search(r'\b(?:linf|l_inf|[lℓ][\s_]*∞)\b|[lℓ][\s_]*∞', scope):
        return ()
    if re.search(r'\b(?:targeted|validation|without|no (?:extra|external)|pretraining|clean accuracy)\b', scope):
        return ()
    if sota.all_windows_requested(scope) or re.search(r'\b(?:20\d{2}|(?:last|past) \d+ months?)\b', scope):
        return ()
    return tuple(metric for metric in ROBUST_METRICS if metric.casefold() in scope)


class _RobustBenchRows(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_table = False
        self.row = self.cell = self.paper_title = None
        self.rows = []

    def handle_starttag(self, tag, attrs):
        if tag == 'table':
            self.in_table = dict(attrs).get('id') == 'cifar10_leaderboard_Linf'
        if not self.in_table:
            return
        if tag == 'tr':
            self.row, self.paper_title = [], None
        elif tag in ('td', 'th') and self.row is not None:
            self.cell = []
        elif tag == 'a' and self.cell is not None and len(self.row) == 1 and self.paper_title is None:
            if dict(attrs).get('href', '').startswith(('https://', 'http://')):
                self.paper_title = []

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)
            if isinstance(self.paper_title, list):
                self.paper_title.append(data)

    def handle_endtag(self, tag):
        if tag == 'table':
            self.in_table = False
        elif tag == 'a' and isinstance(self.paper_title, list):
            self.paper_title = ' '.join(' '.join(self.paper_title).split())
        elif tag in ('td', 'th') and self.cell is not None:
            self.row.append(' '.join(' '.join(self.cell).split()))
            self.cell = None
        elif tag == 'tr' and self.row is not None:
            self.rows.append((self.row, self.paper_title))
            self.row = None


async def search_robustbench(client, plan, seed, metrics):
    snapshot = sota.snapshot(plan, seed)
    snapshot.ranking_scope = 'leaderboard'
    if not seed:
        snapshot.origin_title = ROBUST_ORIGIN
        snapshot.origin_url = 'https://arxiv.org/abs/2010.09670'
    if not (source := await fetch_benchmark_resource(client, ROBUSTBENCH)):
        return snapshot
    parser = _RobustBenchRows()
    parser.feed(source[1].decode('utf-8', errors='replace'))
    if not parser.rows:
        return snapshot
    header = parser.rows[0][0]
    if not {'Method', 'Architecture', *metrics} <= set(header):
        return snapshot
    found = []
    for cells, title in parser.rows[1:]:
        if len(cells) != len(header) or not title or not cells[0].isdigit():
            continue
        row = dict(zip(header, cells))
        for metric in metrics:
            value = re.fullmatch(r'(\d{1,3}(?:\.\d+)?)%', row[metric])
            if not value or Decimal(value[1]) > 100 or not row['Architecture']:
                continue
            evidence = f"{row['Architecture']} | {metric} | {row[metric]}"
            if metric == ROBUST_METRICS[0]:
                if row.get('AA eval. potentially unreliable') == '☑':
                    evidence += ' | RobustBench flags this AutoAttack evaluation as potentially unreliable.'
                if note := row['Method'].removeprefix(title).strip():
                    evidence += f' | {note[:450]}'
            found.append(sota.RankedResult(paper_title=title, model=row['Architecture'], source_url=source[0],
                                           publication_date=None, cites_origin=False, split='test', metric=metric,
                                           protocol=ROBUST_PROTOCOL, direction='higher', score=value[1], unit='%',
                                           quote=evidence, protocol_quote=ROBUST_PROTOCOL))
    ranked = [row for row in sota.rank_results(found) if row.rank == 1]
    snapshot.results = ranked
    if ranked:
        snapshot.status = 'found'
        snapshot.partial = {row.metric for row in ranked} != set(metrics)
    return snapshot


class _DetailRows(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows, self.current, self.cell = {}, None, None

    def handle_starttag(self, tag, attrs):
        if tag == 'tr':
            self.current = []
        elif tag in ('td', 'th') and self.current is not None:
            self.cell = []
        elif tag == 'br' and self.cell is not None:
            self.cell.append(' ')

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag in ('td', 'th') and self.cell is not None and self.current is not None:
            self.current.append(' '.join(''.join(self.cell).split()))
            self.cell = None
        elif tag == 'tr' and self.current is not None:
            if len(self.current) == 2:
                self.rows.setdefault(*self.current)
            self.current = None


def _listed_rows(payload):
    ranked = []
    for row in payload.get('data', []):
        if not isinstance(row, dict) or row.get('pub') != 'yes' or row.get('fine') != 'yes':
            continue
        if not all(isinstance(row.get(key), str) and row[key].strip() for key in ('name', 'pubtitle', 'publink')):
            continue
        if not re.fullmatch(r'[0-9]+', str(row.get('submissionID'))):
            continue
        try:
            score = Decimal(str(row.get('iouclass')))
        except InvalidOperation:
            continue
        if score.is_finite() and 0 < score <= 100:
            ranked.append((score, row))
    ranked.sort(key=lambda item: item[0], reverse=True)
    return [item for track in ('no', 'yes') for item in [item for item in ranked if item[1].get('coarse') == track][:6]]


async def _doi_date(client, row):
    try:
        link = urlsplit(row['publink'])
    except ValueError:
        return None
    if link.scheme != 'https' or link.hostname != 'doi.org' or not re.fullmatch(r'/10\.\d{4,9}/[^\s]{1,190}', link.path):
        return None
    doc = await fetch_benchmark_resource(client, 'https://api.crossref.org/works' + quote(link.path, safe='/'))
    if not doc:
        return None
    try:
        record = json.loads(doc[1])['message']
        if title_key(record['title'][0]) != title_key(row['pubtitle']):
            return None
        for field in ('published-online', 'published', 'published-print'):
            parts = (record.get(field) or {}).get('date-parts', [[]])[0]
            if len(parts) == 3:
                return date(*parts)
    except (ValueError, AttributeError, KeyError, IndexError, TypeError):
        return None
    return None


def _measurement(row, listed, day, details, url, submission_month):
    if details.get('challenge') != 'pixel-level semantic labeling' or details.get('name') != row['name'].strip():
        return None
    try:
        score = Decimal(details.get('IoU Classes', ''))
    except InvalidOperation:
        return None
    if not score.is_finite() or not 0 < score <= 100 or abs(score - listed) > Decimal('0.06'):
        return None
    annotations = details.get('used Cityscapes data')
    external = details.get('used external data')
    if not annotations or external is None:
        return None
    inputs = [flag for flag in ('3dbbox', '16bit', 'depth', 'video') if row.get(flag) == 'yes']
    return sota.RankedResult(paper_title=row['pubtitle'], publication_date=day, submission_month=submission_month,
                             model=row['name'].strip(), source_url=url,
                             metric='mIoU', split='test', protocol='; '.join([annotations, 'external data: ' + (external or 'none declared'), *inputs]),
                             unit='%', direction='higher', score=str(score), cites_origin=False,
                             quote=f'IoU Classes | {score}',
                             protocol_quote=f'used Cityscapes data | {annotations}; used external data | {external}')


async def _arxiv_publication_dates(client, rows):
    ids = {identifier for _, row in rows if (identifier := arxiv.arxiv_id(row['publink']))}
    entries = await arxiv.metadata_feed(client, {'id_list': ','.join(sorted(ids)), 'max_results': len(ids)}) if ids else []
    dates = {}
    for entry in entries:
        identifier = arxiv.arxiv_id(entry.findtext('atom:id', '', arxiv._ATOM))
        published = entry.findtext('atom:published', '', arxiv._ATOM)[:10]
        if identifier and re.fullmatch(r'\d{4}-\d{2}-\d{2}', published):
            try:
                dates[arxiv._versionless(identifier)] = date.fromisoformat(published)
            except ValueError:
                continue
    return dates


async def search(client, plan, seed, cutoff, today, *, submission_dates=False):
    doc = await fetch_benchmark_resource(client, BOARD)
    if not doc:
        return None
    try:
        rows = _listed_rows(json.loads(doc[1]))
    except (ValueError, AttributeError, TypeError):
        return None
    need_publication = not submission_dates or cutoff is not None
    dates = await _arxiv_publication_dates(client, rows) if need_publication else {}
    earliest = None if submission_dates else max(filter(None, (cutoff, sota.published(seed))), default=None)
    windows = list(sota.windows(today, earliest))
    found = []
    partial = False
    for listed, row in rows:
        day = None
        if need_publication:
            identifier = arxiv.arxiv_id(row['publink'])
            day = dates.get(arxiv._versionless(identifier)) if identifier else await _doi_date(client, row)
            if not day or (cutoff and day < cutoff) or day > today:
                continue
        if not submission_dates and not any(window.start <= day <= window.end for window in windows):
            continue
        source = await fetch_benchmark_resource(client, DETAILS + str(row['submissionID']))
        if not source:
            partial = True
            continue
        parser = _DetailRows()
        parser.feed(source[1].decode('utf-8', errors='replace'))
        month = None
        if submission_dates:
            try:
                month = datetime.strptime(parser.rows.get('submission date', ''), '%B, %Y').date()
            except ValueError:
                continue
            if not any(window.start.replace(day=1) <= month <= window.end.replace(day=1) for window in windows):
                continue
        if result := _measurement(row, listed, day, parser.rows, source[0], month.isoformat()[:7] if month else None):
            found.append(result)
    if not found:
        return None
    snapshot = sota.snapshot(plan, seed)
    snapshot.status, snapshot.windows, snapshot.results = 'found', windows, sota.rank_results(found)
    snapshot.ranking_scope = 'all_windows'
    snapshot.partial = submission_dates and partial
    return snapshot
