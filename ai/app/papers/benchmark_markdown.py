"""Read structured papers through the public Papers with Code Markdown API."""

from html import escape
import re

from .benchmark_arxiv import read_html
from .benchmark_text import benchmark_pattern, document_read_budget, fetch_benchmark_resource

_READ = 'https://paperswithcode.co/api/v1/research/papers/{}/read'
_IDENTIFIER = re.compile(r'\d{4}\.\d{4,5}(?:v\d+)?')
_TABLE = re.compile(r'<table\b[^>]*>.*?</table>', re.I | re.S)
_CAPTION = re.compile(r'Table\s+\d+[a-z]?\s*[.:|][ \t]*', re.I)


def paper_id(url):
    prefix, suffix = _READ.split('{}')
    if isinstance(url, str) and url.startswith(prefix) and url.endswith(suffix):
        identifier = url[len(prefix):-len(suffix)]
        if _IDENTIFIER.fullmatch(identifier):
            return identifier
    return None


def read_markdown(body, benchmark):
    """Keep captioned HTML tables alongside the original Markdown."""
    markdown = body.decode('utf-8', errors='replace')
    dataset = benchmark_pattern(benchmark)
    evidence = []
    previous_end = 0
    for match in _TABLE.finditer(markdown):
        preceding = markdown[max(previous_end, match.start() - 1200):match.start()]
        captions = list(_CAPTION.finditer(preceding))
        caption = preceding[captions[-1].start():].splitlines()[0].strip('*_ ') if captions else ''
        table = match[0]
        previous_end = match.end()
        if caption and not re.search(r'<caption\b', table, re.I):
            table = re.sub(r'(<table\b[^>]*>)', lambda tag: tag[0] + f'<caption>{escape(caption)}</caption>', table,
                           count=1, flags=re.I)
        evidence.append(table)
    intro = escape(_TABLE.sub('', markdown)[:1200])
    parsed = read_html(('<article>' + intro + ' '.join(evidence) + '</article>').encode())
    if parsed:
        tables = [table for table in parsed[1] if dataset.search(table['caption'])
                  or any(dataset.search(cell) for row in table['rows'] for cell in row)]
        if tables:
            return markdown, tables
    return None


async def read_paper(client, identifier, benchmark):
    if not isinstance(identifier, str) or not _IDENTIFIER.fullmatch(identifier):
        return None
    url = _READ.format(identifier)

    async def same_paper(target):
        return target == url

    try:
        async with document_read_budget(4.0):
            if result := await fetch_benchmark_resource(client, url, allow_request=same_paper, max_bytes=2_000_000):
                url, body = result
                if parsed := read_markdown(body, benchmark):
                    return url, *parsed
    except TimeoutError:
        pass
    return None
