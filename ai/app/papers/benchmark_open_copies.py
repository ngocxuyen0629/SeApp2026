"""Resolve official and repository copies of a benchmark paper through OpenAlex."""

import asyncio
from collections import deque
from html.parser import HTMLParser
import json
import re
from threading import Lock
from time import monotonic
from urllib.parse import quote, urlencode, urljoin, urlsplit

from ..core.config import settings
from ..core.paper_identity import arxiv_id, is_arxiv
from .benchmark_arxiv import read_html
from .benchmark_rank import title_key
from .benchmark_text import document_read_budget, fetch_benchmark_resource, pause_document_budget

_DOI = re.compile(r'10\.\d{4,9}/[^\s]{1,220}')
_ARCHIVE_PDF = re.compile(r'https://content\.openalex\.org/works/(W\d+)\.pdf')
_WORK_FIELDS = 'id,title,doi,best_oa_location,locations,content_urls'
_BODY_SECTIONS = re.compile(
    r'^\s*(?:\d+(?:\.\d+)*\.?\s+)?'
    r'(?P<section>introduction|(?:materials and )?methods?|experiments?|results?|discussion|conclusions?)'
    r'(?:\s*[:–-]\s*[^\n]{0,35})?\s*$', re.I | re.M,
)
_DOI_LINE = re.compile(r'\s*(?:doi\s*:\s*|https?://doi\.org/)(10\.\d{4,9}/[^\s]+)\s*', re.I)
_ARXIV_MIRRORS = {'ar5iv.org', 'ar5iv.labs.arxiv.org'}
_next_start = 0.0
_archive_retry_at = 0.0
_pace_lock = Lock()


def _doi(value):
    return (value or '').strip().casefold().removeprefix('https://doi.org/').removeprefix('http://doi.org/')


def _document_url(value):
    if not isinstance(value, str):
        return False
    try:
        url = urlsplit(value)
        return (url.scheme in {'http', 'https'} and bool(url.hostname) and url.username is None
                and url.hostname not in _ARXIV_MIRRORS and not is_arxiv(value))
    except ValueError:
        return False


async def _pace(url):
    global _next_start
    target, base = urlsplit(url), urlsplit(settings.openalex_base_url)
    works = base.path.rstrip('/') + '/works'
    if (target.scheme, target.netloc) != (base.scheme, base.netloc) or (
        target.path != works and not target.path.startswith(works + '/')
    ):
        return False
    while True:
        with _pace_lock:
            now = monotonic()
            wait = _next_start - now
            if wait <= 0:
                _next_start = now + .4
                return True
        with pause_document_budget():
            await asyncio.sleep(wait)


def _open_locations(work, doi, *, include_archive=False):
    if not isinstance(work, dict) or (doi and _doi(work.get('doi')) != doi):
        return []
    options = []
    for location in (work.get('best_oa_location'), *(work.get('locations') or [])):
        if not isinstance(location, dict) or not location.get('is_oa'):
            continue
        repository = (location.get('source') or {}).get('type') == 'repository'
        for field in ('pdf_url', 'landing_page_url'):
            url = location.get(field)
            if _document_url(url):
                priority = (field != 'pdf_url', not repository, urlsplit(url).hostname == 'doi.org')
                options.append((priority, url))
    urls = list(dict.fromkeys(url for _, url in sorted(options, key=lambda option: option[0])))
    if include_archive and settings.openalex_api_key:
        archive = (work.get('content_urls') or {}).get('pdf') or ''
        if match := _ARCHIVE_PDF.fullmatch(archive):
            if work.get('id') == f'https://openalex.org/{match[1]}':
                return [*urls[:3], archive]
    return urls


def _openalex_headers():
    key = settings.openalex_api_key
    return {'Authorization': f'Bearer {key.get_secret_value()}'} if key else None


def is_archive_pdf(url):
    return bool(_ARCHIVE_PDF.fullmatch(url))


def archive_quota_limited():
    with _pace_lock:
        return monotonic() < _archive_retry_at


def _note_archive_limit(response):
    if response.status_code != 429:
        return
    retry_after = response.headers.get('retry-after', '')
    delay = int(retry_after) if retry_after.isascii() and retry_after.isdecimal() and len(retry_after) <= 8 else 60
    global _archive_retry_at
    with _pace_lock:
        _archive_retry_at = max(_archive_retry_at, monotonic() + max(delay, 1))


def _note_metadata_limit(response):
    remaining = response.headers.get('x-ratelimit-remaining', '')
    if remaining.isascii() and remaining.isdecimal() and len(remaining) <= 8 and int(remaining) < 100:
        _note_archive_limit(response)


async def _openalex_json(client, path, **params):
    base = settings.openalex_base_url.rstrip('/')
    query = urlencode({'select': _WORK_FIELDS, **params})
    result = await fetch_benchmark_resource(client, f'{base}{path}?{query}', allow_request=_pace,
                                            request_headers=_openalex_headers(), on_http_error=_note_metadata_limit)
    if result:
        try:
            data = json.loads(result[1])
            if isinstance(data, dict):
                return data
        except (TypeError, ValueError):
            pass
    return {}


async def _openalex_urls(client, doi, *, title=None):
    if client is None:
        return []
    doi = _doi(doi)
    if _DOI.fullmatch(doi):
        work = await _openalex_json(client, f'/works/https://doi.org/{quote(doi, safe="/")}')
        if not title or title_key(work.get('title') or '') == title_key(title):
            if urls := _open_locations(work, doi, include_archive=bool(title)):
                return urls
    if title:
        results = (await _openalex_json(client, '/works', **{'search.title': title, 'per_page': 5})).get('results') or []
        matches = [work for work in results if isinstance(work, dict)
                   and title_key(work.get('title') or '') == title_key(title)]
        if len(matches) == 1:
            return _open_locations(matches[0], '', include_archive=True)
    return []


class _JournalHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta = {}
        self.headings = []
        self.heading = None

    def handle_starttag(self, tag, attrs):
        if tag == 'meta':
            attrs = dict(attrs)
            if attrs.get('content'):
                name = (attrs.get('name') or attrs.get('property') or '').casefold()
                self.meta.setdefault(name, attrs['content'])
        if tag in {'h1', 'h2', 'h3', 'h4'}:
            self.heading = []

    def handle_data(self, text):
        if self.heading is not None:
            self.heading.append(text)

    def handle_endtag(self, tag):
        if tag in {'h1', 'h2', 'h3', 'h4'} and self.heading is not None:
            self.headings.append(' '.join(self.heading))
            self.heading = None


def _matches_paper(text, row):
    doi = _doi(row['doi'])
    title = title_key(row['title'])
    opening = text[:8500]
    if title and title in title_key(opening):
        return True
    return bool(doi and any((match := _DOI_LINE.fullmatch(line)) and _doi(match[1]) == doi
                            for line in opening.splitlines()[:24]))


def read_journal_html(body, row):
    page = _JournalHTML()
    page.feed(body.decode('utf-8', errors='replace'))
    page.close()
    doi = _doi(row['doi'])
    identified = bool(doi and any(
        doi == _doi(page.meta.get(field)) for field in ('citation_doi', 'dc.identifier', 'dc.identifier.doi')
    ))
    titles = [page.meta.get(field, '') for field in ('citation_title', 'dc.title', 'og:title')]
    title = title_key(row['title'])
    if not identified and not (title and any(title in title_key(value) for value in titles + page.headings[:2])):
        return None, None

    parsed = read_html(body)
    if parsed is None:
        parsed = read_html(re.sub(rb'<(/?)main(?=[\s>])', rb'<\1article', body, flags=re.I))
    sections = {match['section'].casefold() for match in _BODY_SECTIONS.finditer(parsed[0])} if parsed else set()
    if not (parsed and len(parsed[0].split()) >= 350 and len(sections) >= 2 and
            sections & {'method', 'methods', 'materials and methods', 'experiment', 'experiments', 'result', 'results'}):
        parsed = None
    return parsed, page.meta.get('citation_pdf_url')


async def read_document(client, urls, row, parse_pdf, parse_html, attempted, *,
                        indexed=False, prefer_pdf=False, read_seconds=None):
    """Return parsed text and the source URL for an indexed or DOI-matched copy."""
    pending = deque((url, True) for url in urls)
    budget = 4 if indexed else 6
    html = None
    try:
        async with document_read_budget(read_seconds):
            while pending and budget:
                requested, may_follow = pending.popleft()
                if not _document_url(requested) or requested in attempted:
                    continue
                trusted = indexed or requested in row['pdf_urls']

                async def permit(url):
                    if is_arxiv(url) and trusted and not row['arxiv_id']:
                        row['arxiv_id'] = arxiv_id(url)
                    return _document_url(url)

                attempted.add(requested)
                budget -= 1
                archive = is_archive_pdf(requested)
                if archive:
                    if not settings.openalex_api_key or archive_quota_limited():
                        continue
                    result = await fetch_benchmark_resource(
                        client, requested, pdf=True, allow_request=permit,
                        request_headers=_openalex_headers(), on_http_error=_note_archive_limit,
                    )
                    if result:
                        result = (requested, result[1])
                else:
                    result = await fetch_benchmark_resource(client, requested, allow_request=permit)
                if not result:
                    continue
                final_url, body = result
                if body.startswith(b'%PDF-'):
                    document = await parse_pdf(result)
                    if document and ((trusted and not prefer_pdf) or _matches_paper(document[1], row)):
                        return document, 'pdf', requested
                elif b'<' in body[:64]:
                    parsed, linked_pdf = await parse_html(body, row)
                    if parsed:
                        html = html or ((final_url, *parsed), 'html', requested)
                        if not prefer_pdf:
                            return html
                    if linked_pdf and may_follow:
                        try:
                            pending.appendleft((urljoin(final_url, linked_pdf), False))
                        except ValueError:
                            continue
    except TimeoutError:
        pass
    return html
