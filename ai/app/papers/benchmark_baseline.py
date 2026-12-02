"""Author-reported benchmark measurements independent of leaderboard ranking."""

from datetime import date
from decimal import Decimal
import re
from urllib.parse import urlsplit

from pydantic import BaseModel, Field

from . import benchmark_sota as sota


class BaselineMeasurement(BaseModel):
    paper_title: str
    model: str
    metric: str
    split: str
    protocol: str
    score: str = Field(pattern=r"^[+-]?\d+(?:\.\d+)?$")
    unit: str
    source_url: str
    page: int | None = None
    table: str | None = None
    quote: str
    protocol_source_urls: list[str] = Field(default_factory=list)


class BenchmarkBaselines(BaseModel):
    benchmark: str
    task: str
    results: list[BaselineMeasurement] = Field(default_factory=list)


_TABLE = re.compile(r"\b(?:Table|Tab\.)\s+\d+[a-z]?\b", re.I)
_ALL_HISTORY = re.compile(r"\b(?:all (?:history|years|publication dates)|any year|since (?:its |the )?inception"
                          r"|without (?:a )?date limit|mọi năm|từ khi ra đời|không giới hạn thời gian)\b", re.I)


def date_cutoff(cutoff, scope):
    if cutoff:
        return cutoff.isoformat()
    return None if _ALL_HISTORY.search(scope) else sota._anniversary(date.today(), 3).isoformat()


def date_supported(cutoff, published):
    if not cutoff:
        return True
    try:
        return date.fromisoformat(cutoff) <= date.fromisoformat(str(published)) <= date.today()
    except ValueError:
        return False


def _table_name(evidence):
    found = _TABLE.search(evidence)
    return found[0] if found else None


def source_anchor(url, anchor):
    return urlsplit(url)._replace(fragment=anchor).geturl() if anchor else url


def from_official(paper_title, url, proof):
    (metric, score), = proof["metric_values"].items()
    unit = proof["unit"]
    if metric.casefold() == "anls" and Decimal(1) < Decimal(score) <= Decimal(100):
        unit = "%"
    protocol = ' · '.join(('Official test', *proof.get('protocol_modes', ())))
    return BaselineMeasurement(
        paper_title=paper_title, model=proof["model"], metric=metric, split="test", protocol=protocol,
        score=score, unit=unit, source_url=source_anchor(url, proof.get('anchor')),
        page=proof["page"], table=_table_name(proof["text"]),
        quote=proof["text"], protocol_source_urls=proof["protocol_source_urls"],
    )


def from_ranked(result):
    metric = sota._METRIC_ALIASES.get(sota._key(result.metric), result.metric)
    split = sota._SPLIT_ALIASES.get(sota._key(result.split), result.split)
    return BaselineMeasurement(
        paper_title=result.paper_title, model=result.model, metric=metric, split=split,
        protocol=result.protocol, score=result.score, unit=result.unit, source_url=result.source_url,
        page=result.page, table=_table_name(result.quote), quote=result.quote,
        protocol_source_urls=result.protocol_source_urls,
    )


def distinct(results):
    unique = {}
    for row in results:
        key = (sota._key(row.paper_title), sota._key(row.model), sota._key(row.metric), sota._key(row.split),
               sota._key(row.protocol), Decimal(row.score), row.unit)
        unique.setdefault(key, row)
    return list(unique.values())


def publish_observations(target, observations, cutoff):
    existing = [BaselineMeasurement.model_validate(item) for item in target]
    for result in observations:
        source = urlsplit(result.source_url)
        if (source.scheme in {'http', 'https'} and source.hostname
                and source.hostname.removeprefix('www.') != 'semanticscholar.org'
                and date_supported(cutoff, result.publication_date)):
            existing.append(from_ranked(result))
    target[:] = [row.model_dump(mode='json') for row in distinct(existing)]
