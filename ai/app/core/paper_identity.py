"""Recognize paper links and validate provider identifiers without network access."""

import re
from urllib.parse import unquote, urlsplit

_ARXIV_ID = r'(?:\d{4}\.\d{4,5}|[a-z][a-z.-]*/\d{7})(?:v\d+)?'


def title_key(title: str) -> str:
    return ''.join(char for char in title.casefold() if char.isalnum())


def normalize_doi(value: str | None) -> str:
    return (value or '').strip().casefold().removeprefix('https://doi.org/').removeprefix('http://doi.org/')


def benchmark_pattern(name, *, literal=False):
    if literal:
        terms = r"\s+".join(re.escape(part) for part in name.split())
        return re.compile(rf"(?<![\w+‐‑–-])(?<!\w\.){terms}(?!\w|[.‐‑–-]\w|\+)", re.I)
    parts = re.split(r"[-\s]+|(?<=[A-Za-z])(?=\d+$)", name)
    terms = r"[-‐‑–\s]*".join(re.escape(part) for part in parts)
    return re.compile(rf"(?<!\w){terms}(?!\w)", re.I)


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


def source_identifier(provider: str, value: str) -> str:
    if provider == "openalex" and re.fullmatch(r"W\d+", value):
        return value
    if provider == "semanticscholar" and re.fullmatch(r"[a-fA-F0-9]{40}", value):
        return value
    doi = value.removeprefix("DOI:")
    if re.fullmatch(r"10\.\d{4,9}/[^\s?#]+", doi) and len(doi) <= 255:
        return f"https://doi.org/{doi}" if provider == "openalex" else f"DOI:{doi}"
    raise ValueError("Unsupported source identifier; use a source ID or DOI")
