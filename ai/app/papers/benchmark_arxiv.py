"""Resolve arXiv copies and extract readable full text for benchmark verification."""

import asyncio
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import date, timezone
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
import re
from threading import Lock
from time import monotonic, time
from unicodedata import normalize
from urllib.parse import urlsplit
from xml.etree import ElementTree

from ..core.paper_identity import arxiv_id, is_arxiv
from .benchmark_text import document_slot, fetch_benchmark_resource, pause_document_budget

_ATOM = {'atom': 'http://www.w3.org/2005/Atom'}
_BLOCKS = {'article', 'section', 'div', 'p', 'li', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
           'tr', 'figcaption', 'caption'}
_IGNORED = {'nav', 'script', 'style', 'svg', 'footer', 'annotation'}
# Inline table classes follow LaTeXML-tabular-xhtml.xsl.
# https://github.com/brucemiller/LaTeXML/blob/master/lib/LaTeXML/resources/XSLT/LaTeXML-tabular-xhtml.xsl
_LATEXML_TAGS = {'ltx_tabular': 'table', 'ltx_tr': 'tr', 'ltx_td': 'td', 'ltx_th': 'th'}
_MAX_COLUMNS = 64
_next_request = {}
_retry_until = {}
_schedule_lock = Lock()
_metadata_slot = asyncio.Lock()
_priority_waiters = 0
_FULLTEXT_INTERVAL_SECONDS = 15
_FULLTEXT_START_RESERVE_SECONDS = 4
_RATE_LIMIT_FALLBACK_SECONDS = 60
_fulltext_deadline = ContextVar('m3_arxiv_fulltext_deadline', default=None)


@contextmanager
def fulltext_batch_budget(seconds):
    token = _fulltext_deadline.set(monotonic() + seconds)
    try:
        yield
    finally:
        _fulltext_deadline.reset(token)


def fulltext_starts_before(seconds):
    with _schedule_lock:
        queued = max(0, _next_request.get('fulltext', 0) - monotonic())
    remaining = seconds - _FULLTEXT_START_RESERVE_SECONDS - queued
    return 0 if remaining < 0 else 1 + int(remaining // _FULLTEXT_INTERVAL_SECONDS)


async def _pace(url, *, priority=False):
    global _priority_waiters
    parts = urlsplit(url)
    if parts.hostname == 'export.arxiv.org' and parts.path == '/api/query':
        lane, period = 'metadata', 3
    elif parts.hostname == 'arxiv.org' and parts.path.startswith(('/html/', '/pdf/')):
        lane, period = 'fulltext', _FULLTEXT_INTERVAL_SECONDS
    else:
        return False
    priority = priority and lane == 'fulltext'
    if priority:
        with _schedule_lock:
            _priority_waiters += 1
    try:
        while True:
            with _schedule_lock:
                now = monotonic()
                if now < _retry_until.get(lane, 0):
                    return False
                wait = _next_request.get(lane, 0) - now
                if (lane == 'fulltext' and (deadline := _fulltext_deadline.get()) is not None
                        and now + max(wait, 0) + _FULLTEXT_START_RESERVE_SECONDS > deadline):
                    return False
                if wait <= 0 and (lane != 'fulltext' or priority or not _priority_waiters):
                    _next_request[lane] = now + period
                    return True
            with pause_document_budget(arxiv_queue=lane == 'fulltext'):
                await asyncio.sleep(max(wait, .05))
    finally:
        if priority:
            with _schedule_lock:
                _priority_waiters -= 1


def _note_rate_limit(lane, response):
    if response.status_code != 429:
        return
    retry_after = response.headers.get('retry-after', '').strip()
    delay = _RATE_LIMIT_FALLBACK_SECONDS
    if retry_after.isascii() and retry_after.isdecimal() and len(retry_after) <= 8:
        delay = int(retry_after)
    elif retry_after:
        try:
            retry_at = parsedate_to_datetime(retry_after)
            if retry_at.tzinfo is None:
                retry_at = retry_at.replace(tzinfo=timezone.utc)
            delay = max(0, retry_at.timestamp() - time())
        except (ValueError, OverflowError, OSError):
            pass
    with _schedule_lock:
        _retry_until[lane] = max(_retry_until.get(lane, 0), monotonic() + delay)


def _title_key(title):
    return ' '.join(re.findall(r'[^\W_]+', normalize('NFKC', title).casefold()))


def _versionless(identifier):
    return re.sub(r'v\d+$', '', identifier)


def submission_floor(identifier):
    """Earliest possible date for a modern arXiv identifier."""
    match = re.fullmatch(r'(\d{2})(\d{2})\.\d{4,5}(?:v\d+)?', identifier)
    if match and 1 <= int(match[2]) <= 12:
        return date(2000 + int(match[1]), int(match[2]), 1)
    return None


async def abstract_metadata(client, identifier):
    async def same_paper(url):
        resolved = arxiv_id(url)
        return bool(resolved and _versionless(resolved) == _versionless(identifier)
                    and urlsplit(url).path.startswith('/abs/'))

    result = await fetch_benchmark_resource(
        client, f'https://arxiv.org/abs/{identifier}', allow_request=same_paper, max_bytes=1024 * 1024,
    )
    if not result:
        return {}

    class CitationMetadata(HTMLParser):
        def __init__(self):
            super().__init__()
            self.values = {}

        def handle_starttag(self, tag, attrs):
            if tag == 'meta':
                values = dict(attrs)
                key = values.get('name', '')
                if key.startswith('citation_') and values.get('content'):
                    self.values.setdefault(key, values['content'])

    parser = CitationMetadata()
    parser.feed(result[1].decode('utf-8', errors='replace'))
    published = parser.values.get('citation_date', '').replace('/', '-')
    return {'title': parser.values.get('citation_title', ''), 'abstract': parser.values.get('citation_abstract', ''),
            'publicationDate': published if re.fullmatch(r'\d{4}-\d{2}-\d{2}', published) else None}


async def metadata_feed(client, params):
    url = str(client.build_request('GET', 'https://export.arxiv.org/api/query',
                                   params=params).url)
    async with document_slot(_metadata_slot):
        result = await fetch_benchmark_resource(client, url, allow_request=_pace,
                                                on_http_error=lambda response: _note_rate_limit('metadata', response))
    if not result:
        return []
    try:
        return ElementTree.fromstring(result[1]).findall('atom:entry', _ATOM)
    except ElementTree.ParseError:
        return []


async def find_copy(client, title, identifier=None):
    key = _title_key(title)
    if not key and not identifier:
        return None
    query = 'ti:"' + re.sub(r'["\\\x00-\x1f]', ' ', title)[:300] + '"'
    params = {'id_list': identifier} if identifier else {'search_query': query, 'max_results': 5}
    matches = {}
    for entry in await metadata_feed(client, params):
        found = arxiv_id(entry.findtext('atom:id', '', _ATOM))
        if not found:
            continue
        if identifier:
            if _versionless(identifier) != _versionless(found):
                continue
        elif _title_key(entry.findtext('atom:title', '', _ATOM)) != key:
            continue
        matches[found] = ' '.join(entry.findtext('atom:summary', '', _ATOM).split())
    return next(iter(matches.items())) if len(matches) == 1 else None


def _span_size(classes, axis):
    prefix = f'ltx_{axis}_'
    sizes = [name[len(prefix):] for name in classes if name.startswith(prefix)]
    if not sizes:
        return 1
    return int(sizes[0]) if len(sizes) == 1 and re.fullmatch(r'[1-9][0-9]?', sizes[0]) else 0


def _span_header(rows, width, height, *, keep_groups=False):
    grid = [[None] * width for _ in range(height)]
    for index, row in enumerate(rows[:height]):
        column = 0
        for text, down, across, _ in row:
            while column < width and grid[index][column] is not None:
                column += 1
            if not down or not across or column + across > width or index + down > height:
                return None
            for line in grid[index:index + down]:
                if any(cell is not None for cell in line[column:column + across]):
                    return None
                line[column:column + across] = [text] * across
            column += across
    if not all(cell is not None for row in grid for cell in row):
        return None
    leaves = grid[-1]
    # Keep the leaf label unless it would identify more than one data column.
    header = [' | '.join(dict.fromkeys(label for label in labels if label))
              if keep_groups or leaves.count(leaf) > 1 else leaf for leaf, labels in zip(leaves, zip(*grid))]
    return [label if header.count(label) == 1 else '' for label in header]


def _span_tables(table):
    rows = table['span_rows']
    if len(rows) < 2:
        return []
    width = sum(across for _, _, across, _ in rows[0])
    height = max(down for _, down, _, _ in rows[0])
    if height == 1 and any(across > 1 for _, _, across, _ in rows[0]):
        height = 2
    if not 2 <= width <= _MAX_COLUMNS or not 1 <= height < len(rows):
        return []
    header = _span_header(rows, width, height)
    if not header:
        return []

    sections = []
    records = []
    parent = group = ''
    for row in rows[height:]:
        if len(row) == 1:
            label, down, across, major = row[0]
            if (down, across) != (1, width) or not re.match(r'[^\W\d_]', label):
                return []
            if records:
                sections.append((parent, group, records))
                records = []
            if major:
                parent, group = label, ''
            else:
                group = label
        elif len(row) == width and all(down == across == 1 for _, down, across, _ in row):
            records.append([value for value, _, _, _ in row])
        else:
            # A partly merged measurement must not be copied into multiple columns.
            return []
    if records:
        sections.append((parent, group, records))
    return [{'caption': table['caption'], 'page': None, 'merged': False,
             'scope': ' | '.join(label for label in (parent, group) if label), 'rows': [header, *records]}
            for parent, group, records in sections]


def _attribute_span(attrs, name):
    value = attrs.get(name, '1')
    return int(value) if value and re.fullmatch(r'[1-9][0-9]?', value) else 0


def _native_tables(table):
    rows = table['native_rows']
    if len(rows) < 2:
        return []
    width = sum(across for _, _, across, _ in rows[0])
    if not 2 <= width <= _MAX_COLUMNS:
        return []
    height = max(1, table['header_rows'], *(down for _, down, _, _ in rows[0]))
    # Some LaTeXML versions emit two inline headers without a thead or rowspan.
    if height == 1 and len(rows[1]) > 1 and (
        any(across > 1 or not label for label, _, across, _ in rows[0])
        or any(not label for label, _, _, _ in rows[1])
    ) and all(not re.match(r'^[+-]?(?:\d|\.\d)', label) for label, *_ in rows[1]):
        height = 2
    if height >= len(rows):
        return []
    plain_header = height == 1 and all(down == across == 1 for _, down, across, _ in rows[0])
    header = ([cell[0] for cell in rows[0]] if plain_header else
              _span_header(rows, width, height, keep_groups=True))
    if not header:
        return []

    scope = ''
    sections = []
    records = []
    inherited = {}
    for index, row in enumerate(rows[height:], start=height):
        if len(row) == 1 and row[0][1:3] == (1, width) and re.match(r'[^\W\d_]', row[0][0]):
            if inherited:
                return []
            if records:
                sections.append((scope, records))
                records = []
            scope = row[0][0]
            continue
        cells = [''] * width
        occupied = set(inherited)
        for column, (label, last) in list(inherited.items()):
            cells[column] = label
            if last == index:
                del inherited[column]
        column = 0
        for label, down, across, group_label in row:
            while column in occupied:
                column += 1
            if (not down or not across or column + across > width or index + down > len(rows)
                    or any(position in occupied for position in range(column, column + across))):
                return []
            named_row = column == 0 and re.fullmatch(r'model|network|method', header[0], re.I)
            if (across > 1 and label) or (down > 1 and (
                not (group_label or named_row) or not re.match(r'[^\W\d_]', label)
            )):
                # An ambiguous or merged score cannot identify an individual measurement.
                return []
            cells[column] = label
            if down > 1:
                inherited[column] = (label, index + down - 1)
            occupied.update(range(column, column + across))
            column += across
        if len(occupied) != width:
            return []
        records.append(cells)
    if records:
        sections.append((scope, records))
    return [{'caption': table['caption'], 'page': None, 'merged': False,
             'scope': scope, 'rows': [header, *records]} for scope, records in sections]


class _Article(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_article = False
        self.ignored = None
        self.text = []
        self.tables = []
        self.figure = None
        self.table = None
        self.row = None
        self.cell = None
        self.caption = None
        self.spans = []
        self.table_depth = 0
        self.inline_cells = None
        self.in_thead = False
        self.cell_layout = None

    def handle_starttag(self, tag, attrs):
        if tag == 'article':
            self.in_article = True
        if not self.in_article or self.ignored:
            return
        if tag in _IGNORED:
            self.ignored = tag
            return
        classes = ()
        span = tag == 'span'
        attrs = dict(attrs)
        if span:
            classes = (attrs.get('class') or '').split()
            tag = next((_LATEXML_TAGS[name] for name in classes if name in _LATEXML_TAGS), None)
            self.spans.append(tag)
        if tag in _BLOCKS:
            self.text.append('\n')
        anchor = attrs.get('id') or ''
        anchor = anchor if re.fullmatch(r'[A-Za-z0-9_.:-]{1,160}', anchor) else None
        if tag == 'figure':
            self.figure = {'caption': '', 'tables': [], 'anchor': anchor}
        elif tag == 'table':
            self.table_depth += 1
            if self.table_depth == 1:
                self.table = {'caption': '', 'page': None, 'merged': False}
                if anchor:
                    self.table['anchor'] = anchor
                if span:
                    self.table['span_rows'] = []
                else:
                    self.table.update(native_rows=[], header_rows=0)
            elif self.table_depth == 2 and span and self.cell is not None:
                self.inline_cells = 0
            else:
                self.table['merged'] = True
        elif tag == 'tr' and self.table_depth == 2 and self.inline_cells is not None:
            self.inline_cells = 0
            self.cell.append(' ')
        elif tag in ('th', 'td') and self.table_depth == 2 and self.inline_cells is not None:
            self.inline_cells += 1
            if (self.inline_cells > 1 or any(_span_size(classes, axis) != 1 for axis in ('rowspan', 'colspan'))
                    or any(_attribute_span(attrs, axis) != 1 for axis in ('rowspan', 'colspan'))):
                self.table['merged'] = True
        elif tag == 'msub' and self.cell is not None:
            self.cell.append(' ')
        elif tag == 'thead' and self.table_depth == 1:
            self.in_thead = True
        elif tag == 'tr' and self.table_depth == 1:
            self.row = []
        elif tag in ('th', 'td') and self.table_depth == 1 and self.row is not None:
            self.text.append(' | ')
            self.cell = []
            if 'span_rows' in self.table:
                self.cell_layout = (_span_size(classes, 'rowspan'), _span_size(classes, 'colspan'),
                                    'ltx_border_tt' in classes)
            else:
                self.cell_layout = (_attribute_span(attrs, 'rowspan'), _attribute_span(attrs, 'colspan'),
                                    tag == 'th' and attrs.get('scope') in {'row', 'rowgroup'})
        elif (tag == 'figcaption' and self.figure is not None) or (tag == 'caption' and self.table is not None):
            self.caption = []

    def handle_endtag(self, tag):
        if self.ignored:
            if tag == self.ignored:
                self.ignored = None
            return
        if not self.in_article:
            return
        if tag == 'span' and self.spans:
            tag = self.spans.pop()
        if tag in _BLOCKS:
            self.text.append('\n')
        if tag == 'article':
            self.in_article = False
        elif tag in ('th', 'td') and self.table_depth == 1 and self.cell is not None and self.row is not None:
            value = ' '.join(''.join(self.cell).split())
            self.row.append((value, *self.cell_layout) if self.cell_layout else value)
            self.cell = self.cell_layout = None
        elif tag == 'tr' and self.table_depth == 1 and self.row is not None:
            if self.row:
                if 'span_rows' in self.table:
                    self.table['span_rows'].append(self.row)
                else:
                    self.table['native_rows'].append(self.row)
                    if self.in_thead:
                        self.table['header_rows'] += 1
            self.row = None
        elif tag == 'thead' and self.table_depth == 1:
            self.in_thead = False
        elif tag in ('caption', 'figcaption') and self.caption is not None:
            target = self.table if tag == 'caption' else self.figure
            if target is not None:
                target['caption'] = ' '.join(''.join(self.caption).split())
            self.caption = None
        elif tag == 'table' and self.table_depth:
            if self.table_depth == 2:
                self.inline_cells = None
            self.table_depth -= 1
            if self.table_depth:
                return
            if self.figure is not None:
                self.figure['tables'].append(self.table)
            else:
                self.tables.append(self.table)
            self.table = self.row = self.cell = None
            self.in_thead = False
        elif tag == 'figure' and self.figure is not None:
            for table in self.figure['tables']:
                table['caption'] = table['caption'] or self.figure['caption']
                if self.figure['anchor']:
                    table.setdefault('anchor', self.figure['anchor'])
                self.tables.append(table)
            self.figure = None

    def handle_data(self, data):
        if self.in_article and not self.ignored:
            if (self.table and 'span_rows' in self.table and self.row is not None
                    and self.cell is None and not data.strip()):
                return
            self.text.append(data)
            if self.cell is not None:
                self.cell.append(data)
            if self.caption is not None:
                self.caption.append(data)


def read_html(body):
    article = _Article()
    article.feed(body.decode('utf-8', errors='replace'))
    article.close()
    text = '\n'.join(' '.join(line.split()) for line in ''.join(article.text).splitlines() if line.strip())
    tables = []
    for table in article.tables:
        if table['merged'] or not table['caption']:
            continue
        parsed = _span_tables(table) if 'span_rows' in table else _native_tables(table)
        if anchor := table.get('anchor'):
            for result in parsed:
                result['anchor'] = anchor
        tables.extend(parsed)
    return (text, tables) if len(text.split()) >= 20 else None


async def download(client, identifier, *, pdf, priority=False):
    kind = 'pdf' if pdf else 'html'

    async def same_format(url):
        found = arxiv_id(url)
        return (bool(found) and _versionless(found) == _versionless(identifier)
                and urlsplit(url).path.startswith(f'/{kind}/')
                and await (_pace(url, priority=True) if priority else _pace(url)))

    return await fetch_benchmark_resource(client, f'https://arxiv.org/{kind}/{identifier}',
                                          pdf=pdf, allow_request=same_format,
                                          on_http_error=lambda response: _note_rate_limit('fulltext', response))
