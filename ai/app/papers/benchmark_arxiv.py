"""Resolve arXiv copies and extract readable full text for benchmark verification."""

import asyncio
from html.parser import HTMLParser
import re
from threading import Lock
from time import monotonic
from unicodedata import normalize
from urllib.parse import urlsplit
from xml.etree import ElementTree

from ..core.paper_identity import arxiv_id, is_arxiv
from .benchmark_text import document_slot, fetch_benchmark_resource, pause_document_budget

_ATOM = {'atom': 'http://www.w3.org/2005/Atom'}
_BLOCKS = {'article', 'section', 'div', 'p', 'li', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
           'tr', 'figcaption', 'caption'}
_IGNORED = {'nav', 'script', 'style', 'svg', 'footer'}
_next_request = {}
_schedule_lock = Lock()
_metadata_slot = asyncio.Lock()


async def _pace(url):
    parts = urlsplit(url)
    if parts.hostname == 'export.arxiv.org' and parts.path == '/api/query':
        lane, period = 'metadata', 3
    elif parts.hostname == 'arxiv.org' and parts.path.startswith(('/html/', '/pdf/')):
        lane, period = 'fulltext', 15
    else:
        return False
    while True:
        with _schedule_lock:
            now = monotonic()
            wait = _next_request.get(lane, 0) - now
            if wait <= 0:
                _next_request[lane] = now + period
                return True
        with pause_document_budget():
            await asyncio.sleep(wait)


def _title_key(title):
    return ' '.join(re.findall(r'[^\W_]+', normalize('NFKC', title).casefold()))


def _versionless(identifier):
    return re.sub(r'v\d+$', '', identifier)


async def metadata_feed(client, params):
    url = str(client.build_request('GET', 'https://export.arxiv.org/api/query',
                                   params=params).url)
    async with document_slot(_metadata_slot):
        result = await fetch_benchmark_resource(client, url, allow_request=_pace)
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

    def handle_starttag(self, tag, attrs):
        if tag == 'article':
            self.in_article = True
        if not self.in_article or self.ignored:
            return
        if tag in _IGNORED:
            self.ignored = tag
            return
        if tag in _BLOCKS:
            self.text.append('\n')
        if tag == 'figure':
            self.figure = {'caption': '', 'tables': []}
        elif tag == 'table' and self.table is None:
            self.table = {'caption': '', 'rows': [], 'page': None, 'merged': False}
        elif tag == 'tr' and self.table is not None:
            self.row = []
        elif tag in ('th', 'td') and self.row is not None:
            self.text.append(' | ')
            self.cell = []
            self.table['merged'] |= any(key in ('rowspan', 'colspan') and value != '1' for key, value in attrs)
        elif (tag == 'figcaption' and self.figure is not None) or (tag == 'caption' and self.table is not None):
            self.caption = []

    def handle_endtag(self, tag):
        if self.ignored:
            if tag == self.ignored:
                self.ignored = None
            return
        if not self.in_article:
            return
        if tag in _BLOCKS:
            self.text.append('\n')
        if tag == 'article':
            self.in_article = False
        elif tag in ('th', 'td') and self.cell is not None and self.row is not None:
            self.row.append(' '.join(''.join(self.cell).split()))
            self.cell = None
        elif tag == 'tr' and self.row is not None:
            if self.row:
                self.table['rows'].append(self.row)
            self.row = None
        elif tag in ('caption', 'figcaption') and self.caption is not None:
            target = self.table if tag == 'caption' else self.figure
            if target is not None:
                target['caption'] = ' '.join(''.join(self.caption).split())
            self.caption = None
        elif tag == 'table' and self.table is not None:
            if self.figure is not None:
                self.figure['tables'].append(self.table)
            else:
                self.tables.append(self.table)
            self.table = self.row = self.cell = None
        elif tag == 'figure' and self.figure is not None:
            for table in self.figure['tables']:
                table['caption'] = table['caption'] or self.figure['caption']
                self.tables.append(table)
            self.figure = None

    def handle_data(self, data):
        if self.in_article and not self.ignored:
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
    # Merged cells stay in the text, where they cannot misalign the dataset and metric columns.
    tables = [table for table in article.tables if not table['merged'] and table['caption'] and len(table['rows']) > 1
              and len({len(row) for row in table['rows']}) == 1]
    return (text, tables) if len(text.split()) >= 20 else None


async def download(client, identifier, *, pdf):
    kind = 'pdf' if pdf else 'html'

    async def same_format(url):
        found = arxiv_id(url)
        return (bool(found) and _versionless(found) == _versionless(identifier)
                and urlsplit(url).path.startswith(f'/{kind}/') and await _pace(url))

    return await fetch_benchmark_resource(client, f'https://arxiv.org/{kind}/{identifier}',
                                          pdf=pdf, allow_request=same_format)
