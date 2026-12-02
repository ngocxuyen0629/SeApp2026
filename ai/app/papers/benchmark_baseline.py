"""Author-reported benchmark measurements independent of leaderboard ranking."""

from datetime import date
from decimal import Decimal
import re
from urllib.parse import urlsplit

from pydantic import BaseModel, Field

from . import benchmark_sota as sota
from .benchmark_text import TABLE_NUMBER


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


_TABLE = re.compile(rf"\b(?:Table|Tab\.)\s+{TABLE_NUMBER}\b", re.I)
_COMPARED_AUTHOR = re.compile(
    rf'^(?:Table|Tab\.)\s+{TABLE_NUMBER}\s*[:.]\s*(?:Performance|Results) of (.{{2,100}}?) '
    r'(?:compared (?:with|to)|against)\b', re.I,
)
_COMPLETION_RATE = re.compile(r'\b(?:exact )?task completion rate as a percentage\b', re.I)
_EVALUATED_SPLIT = re.compile(r'\b(test|validation) sets? of ([^.]+)', re.I)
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


def dataset_column_caption(plan, paper_title, caption):
    """Identify the author and split in a caption that defines benchmark columns."""
    author = _COMPARED_AUTHOR.match(caption)
    split = _EVALUATED_SPLIT.search(caption)
    if (not author or not sota._mentions(author[1], paper_title) or not split or not _COMPLETION_RATE.search(caption)
            or not sota.benchmark_in_evidence(plan, split[2])):
        return None
    accepted = {'accuracy', 'success rate', 'task success rate', 'task completion rate', 'exact task completion rate'}
    if not any(sota._key(metric.partition('(')[0]) in accepted for metric in plan.metrics):
        return None
    return author[1], split[1].casefold()


def from_dataset_columns(plan, paper_title, url, table):
    """Ground task completion when the caption defines the metric and columns identify datasets."""
    caption = table['caption']
    details = dataset_column_caption(plan, paper_title, caption)
    if details is None:
        return []
    author, split = details
    header, *records = table['rows']
    columns = [index for index, label in enumerate(header[1:], start=1) if label.casefold() == plan.name.casefold()]
    if len(columns) != 1 or sota._key(header[0]) not in {'method', 'model', 'system', 'agent'}:
        return []
    column, = columns
    owner = sota._key(author)
    return [
        BaselineMeasurement(
            paper_title=paper_title, model=record[0], metric='Task completion rate', split=split,
            protocol=f'{plan.name} {split} set', score=score, unit='%',
            source_url=source_anchor(url, table.get('anchor')), page=table['page'], table=_table_name(caption),
            quote=f'{caption}\n{record[0]} | {header[column]} | {record[column]}',
        )
        for record in records
        if len(record) > column and (
            sota._key(record[0]) == owner or sota._key(record[0]).startswith(owner + ' ')
        ) and (score := sota.table_score(record[column])) and Decimal(0) <= Decimal(score) <= Decimal(100)
    ]


def from_captioned_success_table(plan, paper_title, url, table):
    caption = table['caption']
    if (not re.search(r'\bsuccess rate\b', caption, re.I) or not sota.benchmark_in_evidence(plan, caption)
            or not any('success rate' in sota._key(metric) for metric in plan.metrics)):
        return []
    header, *records = table['rows']
    if not header or sota._key(header[0]) not in {'method', 'model', 'system', 'agent'}:
        return []
    columns = [i for i, label in enumerate(header[1:], 1)
               if re.fullmatch(r'(?:SR|(?:task )?success rate)\s*\(\s*%\s*\)', label, re.I)]
    if len(columns) != 1:
        return []
    column, = columns
    split = re.search(r'\b(test|validation)\s+(?:set|split)\b', caption, re.I)
    split = split[1].casefold() if split else ''
    return [BaselineMeasurement(
        paper_title=paper_title, model=owned[1].strip(), metric='Task success rate', split=split,
        protocol=f'{plan.name} {split} set' if split else '', score=score, unit='%',
        source_url=source_anchor(url, table.get('anchor') or (f"page={table['page']}" if table['page'] else None)),
        page=table['page'], table=_table_name(caption), quote=f'{caption}\n' + ' | '.join(record),
    ) for record in records if len(record) > column and (owned := re.fullmatch(r'(.+?)\s*\(ours\)', record[0], re.I))
        and (score := sota.table_score(record[column])) and Decimal(0) <= Decimal(score) <= Decimal(100)]


def from_captioned_average(plan, paper_title, url, table, text):
    caption = table['caption']
    author = re.search(r'\bof published[^.,]{0,100}\band ([A-Z][A-Z0-9]{1,10})\b', caption)
    if (not author or not re.search(r'\bsuccess rates?\b', caption, re.I)
            or not sota.benchmark_in_evidence(plan, caption)
            or not any('success rate' in sota._key(metric) for metric in plan.metrics)):
        return []
    owner = author[1]
    initials = ''.join(word[0].upper() for word in re.findall(r'[A-Za-z]+', paper_title)[:len(owner)])
    header, *records = table['rows']
    columns = [i for i, label in enumerate(header[1:], 1) if sota._key(label) == 'average']
    if owner != initials or len(columns) != 1 or sota._key(header[0]) not in {'method', 'model', 'system', 'agent'}:
        return []
    column, = columns
    scores = {Decimal(match[1]) for sentence in re.split(r'(?<=[.!?])\s+', text)
              if sota.benchmark_in_evidence(plan, sentence) and re.search(rf'\b{owner}\b', sentence)
              for match in re.finditer(r'\baverage success rate of (\d+(?:\.\d+)?)\s*%', sentence, re.I)}
    output = []
    for row in records:
        if len(row) <= column or not (method := re.fullmatch(rf'{owner}(?:[ _-]?([a-z]+))?', row[0].replace('\u200b', ''))):
            continue
        if not (score := sota.table_score(row[column])) or Decimal(score) not in scores or Decimal(score) > 100:
            continue
        output.append(BaselineMeasurement(
            paper_title=paper_title, model=' '.join(filter(None, (owner, method[1]))),
            metric='Average task success rate', split='', protocol=f'Average across {plan.name} domains',
            score=score, unit='%', source_url=source_anchor(url, table.get('anchor')), page=table['page'],
            table=_table_name(caption), quote=f'{caption}\n' + ' | '.join(row),
        ))
    return output


def from_author_tables(plan, paper, url, text, tables):
    populated = [table for table in tables if table['rows']]
    sources = []
    linkable = urlsplit(url).scheme in {'http', 'https'}
    for table in populated:
        source = source_anchor(url, f"page={table['page']}") if linkable and table['page'] else url
        sources.extend(sota.table_sources(table, paper, source, plan=plan))
    measurements = [from_ranked(item) for item in sota.table_observations(plan, [paper], {paper['id']: sources}, set())]
    for table in populated:
        measurements.extend(from_dataset_columns(plan, paper['title'], url, table))
        measurements.extend(from_captioned_success_table(plan, paper['title'], url, table))
        measurements.extend(from_captioned_average(plan, paper['title'], url, table, text))
    return measurements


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
