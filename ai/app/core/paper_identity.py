"""Recognize arXiv links and identifiers without fetching documents."""

import re
from urllib.parse import unquote, urlsplit

_ARXIV_ID = r'(?:\d{4}\.\d{4,5}|[a-z][a-z.-]*/\d{7})(?:v\d+)?'


def is_arxiv(url: str) -> bool:
    try:
        host = (urlsplit(url).hostname or '').lower().rstrip('.')
    except ValueError:
        return False
    return host == 'arxiv.org' or host.endswith('.arxiv.org')


def arxiv_id(value: str | None) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    if value.casefold().startswith('10.48550/arxiv.'):
        value = value[len('10.48550/arxiv.'):]
    elif '://' in value:
        if not is_arxiv(value):
            return None
        match = re.fullmatch(r'/(?:abs|html|pdf)/(' + _ARXIV_ID + r')(?:\.pdf)?', unquote(urlsplit(value).path), re.I)
        return match[1] if match else None
    return value if re.fullmatch(_ARXIV_ID, value, re.I) else None
