"""Source-backed benchmark leaders within recent publication windows."""

from datetime import date, timedelta
from decimal import Decimal
from itertools import groupby
import re
from typing import Literal
from urllib.parse import quote

from pydantic import BaseModel, Field, ValidationError

from .benchmark_evidence import table_model_columns, table_score
from .benchmark_text import benchmark_pattern

_CANDIDATES = 12
_DAY = timedelta(days=1)
_NUMBER = r"(?<![\w.,+-])[+-]?\d+(?:\.\d+)?(?!\w|[.,]\d)"
_METRIC_ALIASES = {
    "accuracy": "accuracy", "acc": "accuracy",
    "miou": "mIoU", "mean iou": "mIoU", "mean intersection over union": "mIoU",
    "wer": "WER", "word error rate": "WER",
    "cer": "CER", "character error rate": "CER",
}
_SPLIT_ALIASES = {"val": "validation", "validation set": "validation", "validation split": "validation",
                  "test set": "test", "test split": "test"}
_KNOWN_DIRECTIONS = {"mIoU": "higher", "WER": "lower", "CER": "lower", "accuracy": "higher"}
_OWN_ROW = re.compile(r"\s*\(ours\)\s*$", re.I)
_AUTHOR_MEASUREMENT = re.compile(r"\b(?:our\s+|we\s+(?:achieve|obtain|report|measure|evaluate)\b)", re.I)
_EXTERNAL_MEASUREMENT = re.compile(r"\b(?:previously (?:published|reported)|(?:reported|taken|copied) from)\b", re.I)
_DOCUMENTED_SETUP = re.compile(
    r"\bwithout (?:using )?(?:any )?(?:extra|external|additional) (?:segmentation )?(?:datasets|training data)\b"
    r"|\b(?:using|under|following) (?:the )?official (?:evaluation )?protocol\b"
    r"|\b(?:zero|one|few|\d+)[- ]shot (?:chain[- ]of[- ]thought |standard |tool[- ]integrated )?prompting\b", re.I,
)
_VARIANT_SUFFIX = re.compile(r'(?:[-‐‑–_]\w|\+)', re.I)
_SPLIT_LABEL = re.compile(
    r'\b(?:validation|val(?=$|\s+(?:set|split))|test(?:[-_ ](?:clean|other))?(?![-‐‑– ](?:time|only|free)\b)'
    r'|train(?:ing)?(?=[-_ ](?:set|split)\b))\b', re.I,
)
_ATTACK_NORM = re.compile(
    r'(?<![\w-])[lℓ][\s_]*(inf(?:inity)?|∞|[12])(?![\w-])'
    r'(?:\s*[,;]?\s*(?:(?:eps(?:ilon)?|[εϵ]|radius)\s*[:=]?\s*|=\s*)?'
    r'(\d+(?:\.\d+)?(?:\s*/\s*\d+)?)(?!\s*%|[\w/]|\.\d))?', re.I,
)
_SAMPLING = re.compile(r'\b(pass|maj|rm)\s*@\s*(\d+)\b', re.I)
_ROW_QUALIFIERS = {"arch", "architecture", "data", "training data", "param", "params", "parameters",
                   "image size", "resolution", "subset", "text sup"}


class Window(BaseModel):
    start: date
    end: date


class ExtractedResult(BaseModel):
    paper_id: str
    model: str = Field(min_length=1, max_length=160)
    metric: str = Field(min_length=1, max_length=100)
    split: str = Field(min_length=1, max_length=100)
    protocol: str = Field(min_length=1, max_length=220)
    score: str = Field(pattern=r"^[+-]?\d{1,12}(?:\.\d{1,12})?$")
    unit: Literal["%", "number", ""] | None = None
    direction: Literal["higher", "lower"]
    source: int = Field(ge=0)
    quote: str = Field(min_length=12, max_length=650)
    protocol_quote: str = Field(min_length=8, max_length=500)


class RankedResult(BaseModel):
    paper_title: str
    source_url: str
    page: int | None = None
    publication_date: date | None
    cites_origin: bool
    model: str
    metric: str
    split: str
    protocol: str
    score: str
    unit: str
    direction: str
    quote: str
    protocol_quote: str
    rank: int = 0
    submission_month: str | None = None
    protocol_source_urls: list[str] = Field(default_factory=list)


class VisualObservation(BaseModel):
    paper_title: str
    source_url: str
    page: int
    model: str
    metric: str
    score: str
    unit: str
    protocol: str


class BenchmarkSota(BaseModel):
    benchmark: str
    task: str
    origin_title: str
    origin_url: str | None = None
    status: Literal["found", "not_found", "incomplete"] = "incomplete"
    ranking_scope: Literal["latest_window", "all_windows", "leaderboard"] = "latest_window"
    partial: bool = False
    windows: list[Window] = Field(default_factory=list)
    results: list[RankedResult] = Field(default_factory=list)
    visual_observations: list[VisualObservation] = Field(default_factory=list)


def all_windows_requested(scope):
    return bool(re.search(
        r'\b(?:(?:across|over|within|in|during|of) (?:the )?(?:last|past|all) (?:3|three) years'
        r'|(?:across|over) (?:all|multiple) (?:years|windows)|overall (?:best|sota|leader)'
        r'|(?:trong|qua|suốt) (?:cả )?(?:3|ba) năm|(?:qua|so sánh) các năm|từng năm)\b', scope, re.I,
    ))


def _paper_url(row):
    return f"https://www.semanticscholar.org/paper/{quote(row['id'], safe='')}"


def snapshot(plan, seed):
    return BenchmarkSota(benchmark=plan.name, task=plan.task, origin_title=seed["title"] if seed else plan.seed_title,
                         origin_url=(seed.get('documentation') or _paper_url(seed)) if seed else None)


def _anniversary(day, years):
    try:
        return day.replace(year=day.year - years)
    except ValueError:
        return day.replace(year=day.year - years, day=28)


def windows(today, cutoff):
    for years in range(3):
        end = _anniversary(today, years)
        start = max(_anniversary(today, years + 1) + _DAY, cutoff or date.min)
        if start > end:
            break
        yield Window(start=start, end=end)


def published(row):
    try:
        return date.fromisoformat(row["publication_date"] or "")
    except (TypeError, ValueError):
        return None


def candidates(rows, plan, window, citing_ids, *, task_ids=()):
    patterns = [benchmark_pattern(name) for name in (plan.name, *plan.aliases)]

    def priority(row):
        text = f"{row['title']} {row['abstract']}"
        return (row["id"] in task_ids, any(pattern.search(text) for pattern in patterns),
                sum(bool(benchmark_pattern(term).search(text)) for term in plan.terms),
                row["id"] in citing_ids, bool(row["pdf_urls"]), published(row))

    # Exact dates avoid guessing which rolling year contains a year-only record.
    dated = [row for row in rows if (day := published(row)) and window.start <= day <= window.end]
    return sorted(dated, key=priority, reverse=True)[:_CANDIDATES]


def _flat(value):
    return " ".join(value.split())


def _key(value):
    return re.sub(r"[\W_]+", " ", value.casefold()).strip()


def _mentions(value, text):
    return f" {_key(value)} " in f" {_key(text)} "


def benchmark_in_evidence(plan, text):
    canonical = benchmark_pattern(plan.name, literal=plan.exact_benchmark_name)
    features = [canonical]
    for alias in plan.aliases:
        base = canonical.match(alias)
        if not base or not _VARIANT_SUFFIX.match(alias[base.end():]):
            features.append(benchmark_pattern(alias))
    matches = [match for pattern in features for match in pattern.finditer(text)]
    return bool(matches) and not any(_VARIANT_SUFFIX.match(text[match.end():]) for match in matches)


def _split_conflicts(text, split):
    expected = _SPLIT_ALIASES.get(_key(split), _key(split))
    for label in _SPLIT_LABEL.findall(text):
        value = _SPLIT_ALIASES.get(_key(label), _key(label))
        if value != expected and not (value == 'test' and expected.startswith('test ')):
            return True
    return False


def _attack_parameters(text):
    return {('inf' if norm.casefold() in {'inf', 'infinity', '∞'} else norm, re.sub(r'\s+', '', epsilon))
            for norm, epsilon in _ATTACK_NORM.findall(text)}


def _reasoning_modes(text):
    modes = set()
    if re.search(r'\b(?:chain[- ]of[- ]thought|cot|without (?:external )?tools?)\b', text, re.I):
        modes.add('cot')
    if re.search(r'\b(?:tool[- ]integrated|tir|program[- ]of[- ]thought|with (?:external )?tools?)\b', text, re.I):
        modes.add('tool')
    return modes


def supports_measurement_scope(plan, evidence, setup, split, *, column=''):
    """Require the quoted measurement and its setup to agree on scope."""
    if not benchmark_in_evidence(plan, evidence) or any(_split_conflicts(text, split) for text in (column or evidence, setup)):
        return False
    attacks = [_attack_parameters(text) for text in (evidence, setup)]
    norms = [{norm for norm, _ in values} for values in attacks]
    if all(norms) and (norms[0] != norms[1] or len(norms[0]) != 1):
        return False
    epsilons = [{epsilon for _, epsilon in values if epsilon} for values in attacks]
    if all(epsilons) and (epsilons[0] != epsilons[1] or len(epsilons[0]) != 1):
        return False
    for extract in (_reasoning_modes, lambda text: set(_SAMPLING.findall(text.casefold()))):
        left, right = extract(evidence), extract(setup)
        if left and right and (left != right or len(left) != 1):
            return False
    return True


def table_column_scopes(table):
    if "column_scopes" in table:
        return table["column_scopes"]
    labels = [_key(str(label or "")) for label in table["rows"][0][1:]]
    return {str(index): None for index, label in enumerate(labels, 1) if label and labels.count(label) > 1}


def table_sources(table, row, url, *, plan=None):
    header, *records = table["rows"]
    scopes = table_column_scopes(table)
    caption = "\n".join(part for part in (table["caption"], table.get("scope")) if part)
    model_columns = table_model_columns(header)

    def owner_signal(model):
        model = str(model or "")
        family = model.split("-", 1)[0]
        return (bool(re.search(r"\bours\b|\bproposed\b", model, re.I)),
                bool(model and (_mentions(model, row["title"]) or len(family) >= 5 and _mentions(family, row["title"]))))

    if model_columns is None:
        def row_sources():
            for record in sorted(filter(None, records), key=lambda row: owner_signal(row[0]), reverse=True):
                fields = list(zip(header[1:], record[1:]))
                qualifiers = [f"{label} | {value}" for label, value in fields
                              if label and value and _key(label) in _ROW_QUALIFIERS]
                source_row = " | ".join([str(record[0] or ""), *qualifiers])
                for index, (label, value) in enumerate(fields, 1):
                    if label and _key(label) not in _ROW_QUALIFIERS:
                        yield index, record[0], label, value, source_row

        record_sources = row_sources()
    else:
        columns = sorted(enumerate(model_columns, start=1), key=lambda item: owner_signal(item[1]), reverse=True)
        record_sources = ((index, model, record[0], record[index], header[index])
                          for index, model in columns for record in records if index < len(record))
    cells = []
    for index, model, label, value, source_header in record_sources:
        scope = scopes.get(str(index))
        if str(index) in scopes and (not scope or plan is None or not benchmark_in_evidence(plan, scope)):
            continue
        raw = str(value or "").strip()
        if not model or not label or not (score := table_score(raw)):
            continue
        evidence = " | ".join(str(part) for part in (source_header or model, scope, label, raw) if part)
        cells.append({
            "url": url, "page": table["page"], "score": score,
            "unit": "%" if "%" in f"{label} {raw}" else "number",
            "caption": caption, "model": str(model), "column": str(label), "dataset": scope,
            "text": f"{caption}\n{evidence}"[:1000],
        })
        if len(cells) == 12:
            break
    return cells


def _verified_unit(result, evidence, source):
    if "score" in source and Decimal(source["score"]) != Decimal(result.score):
        return None
    units = set()
    for match in re.finditer(_NUMBER, evidence):
        if Decimal(match.group()) == Decimal(result.score):
            suffix = evidence[match.end():].lstrip()
            units.add(source.get("unit") or ("%" if re.match(r"[%％]|percent\b|per cent\b", suffix, re.I) else "number"))
    if result.unit:
        return result.unit if result.unit in units else None
    return units.pop() if len(units) == 1 else None


def _column_measurement(label):
    column = _key(label)
    splits = {**_SPLIT_ALIASES, "test": "test", "validation": "validation"}
    for split_alias, split in splits.items():
        for metric_alias, metric in _METRIC_ALIASES.items():
            if column in {f"{metric_alias} {split_alias}", f"{split_alias} {metric_alias}"}:
                return split, metric
    return None


def author_table_score(source, plan):
    """Use an explicit author row and labeled split/metric column with a documented setup."""
    model = source.get("model", "")
    own = _OWN_ROW.search(model)
    if not own or not model[:own.start()].strip():
        return None
    caption = source["caption"]
    if re.search(r"\bablation\b|\bcorrupt(?:ed|ion|ions)\b", caption, re.I):
        return None
    task_words = {word for word in _key(plan.task).split() if len(word) > 3 and word not in {"with", "from", "task"}}
    if not task_words & set(_key(caption).split()):
        return None
    setup = _DOCUMENTED_SETUP.search(caption)
    result = _column_measurement(source["column"])
    if not setup or not result or setup.group() not in source["text"]:
        return None
    split, metric = result
    evidence = f"{source.get('dataset') or ''} {caption}"
    if not supports_measurement_scope(plan, evidence, setup.group(), split, column=source['column']):
        return None
    return {
        "model": model[:own.start()].strip(), "metric": metric, "split": split, "protocol": setup.group(),
        "score": source["score"], "unit": source["unit"], "direction": _KNOWN_DIRECTIONS[metric],
        "quote": _flat(source["text"]), "protocol_quote": _flat(setup.group()),
    }


def _ranked(row, source, citing_ids, measurement):
    return RankedResult(
        paper_title=row["title"], source_url=source.get("url") or _paper_url(row), page=source.get("page"),
        publication_date=published(row), cites_origin=row["id"] in citing_ids, **measurement,
    )


def table_observations(plan, rows, sources, citing_ids):
    return [_ranked(row, source, citing_ids, result)
            for row in rows for source in sources[row["id"]]
            if (result := author_table_score(source, plan))]


def provisional_table_score(source, plan, title):
    """Keep an identified author-owned table cell when the visible setup is incomplete."""
    model = source['model']
    own = _OWN_ROW.search(model)
    if not own or not benchmark_in_evidence(plan, source.get('dataset') or source['caption']):
        return None
    if re.search(r'\bablation\b|\bcorrupt(?:ed|ion|ions)\b', source['caption'], re.I):
        return None
    measurement = _column_measurement(source['column'])
    metric = measurement[1] if measurement else next((
        normalized for label, normalized in _METRIC_ALIASES.items() if _mentions(label, source['column'])
    ), None)
    if not metric:
        return None
    setup = _DOCUMENTED_SETUP.search(source['caption'])
    return VisualObservation(paper_title=title, source_url=source['url'], page=source['page'],
                             model=model[:own.start()].strip(), metric=metric, score=source['score'],
                             unit=source['unit'], protocol=setup[0] if setup else '')


def measurement_key(row):
    metric = _METRIC_ALIASES.get(_key(row.metric), _key(row.metric))
    split = _SPLIT_ALIASES.get(_key(row.split), _key(row.split))
    model = _OWN_ROW.sub("", row.model)
    return (row.paper_title, row.publication_date, _key(model), split, metric, Decimal(row.score), row.unit)


def extract_verified(output, plan, rows, sources, citing_ids):
    parsed = []
    for value in output[:48]:
        try:
            result = ExtractedResult.model_validate(value)
        except ValidationError:
            continue
        if result.paper_id not in rows:
            continue
        inputs = sources[result.paper_id]
        if result.source >= len(inputs):
            continue
        source = inputs[result.source]
        evidence, setup = _flat(result.quote), _flat(result.protocol_quote)
        source_text = _flat(source["text"])
        offset = source_text.find(evidence)
        if offset < 0 or not any(setup in _flat(item["text"]) for item in inputs):
            continue
        row = rows[result.paper_id]
        own = (_OWN_ROW.search(source.get("model", "")) or _mentions(result.model, row["title"])
               or ("model" not in source and _AUTHOR_MEASUREMENT.search(evidence)))
        if not own or _EXTERNAL_MEASUREMENT.search(source_text[max(0, offset - 32):offset + len(evidence)]):
            continue
        if setup not in evidence and not benchmark_in_evidence(plan, setup):
            continue
        unit = _verified_unit(result, evidence, source)
        if not unit:
            continue
        if not _mentions(result.model, evidence):
            continue
        column = _column_measurement(source.get("column", ""))
        if not supports_measurement_scope(plan, evidence, setup, result.split, column=source['column'] if column else ''):
            continue
        if column:
            split = _SPLIT_ALIASES.get(_key(result.split), _key(result.split))
            metric = _METRIC_ALIASES.get(_key(result.metric), result.metric)
            if ((split, metric) != column or not _mentions(source["column"], evidence)
                    or _key(_OWN_ROW.sub("", result.model)) != _key(_OWN_ROW.sub("", source["model"]))):
                continue
        elif not all(_mentions(label, evidence) for label in (result.metric, result.split)):
            continue
        if not _mentions(result.protocol, setup):
            continue
        measurement = result.model_dump(exclude={"paper_id", "source"})
        measurement.update(unit=unit, quote=evidence, protocol_quote=setup)
        parsed.append(_ranked(row, source, citing_ids, measurement))
    return parsed


def rank_results(rows):
    def key(row):
        return (_key(row.split), _key(row.metric), _key(row.protocol), row.unit)

    normalized = []
    for row in rows:
        metric = _METRIC_ALIASES.get(_key(row.metric), row.metric)
        split = _SPLIT_ALIASES.get(_key(row.split), row.split)
        normalized.append(row.model_copy(update={
            "metric": metric, "split": split, "direction": _KNOWN_DIRECTIONS.get(metric, row.direction),
        }))
    ranked = []
    for _, group in groupby(sorted(normalized, key=key), key=key):
        observations = list(group)
        if len({row.direction for row in observations}) != 1:
            ranked.extend(observations)
            continue
        seen = set()
        prior_score = None
        rank = 0
        for row in sorted(observations, key=lambda item: Decimal(item.score),
                          reverse=observations[0].direction == "higher"):
            score = Decimal(row.score)
            identity = (row.paper_title, _key(row.model), score)
            if identity in seen:
                continue
            seen.add(identity)
            if score != prior_score:
                rank = len(seen)
                prior_score = score
            ranked.append(row.model_copy(update={"rank": rank}))
    return ranked


EXTRACT_PROMPT = """Extract only measurements the authors report for their own main models on the exact original
benchmark and requested task. Include alternate metrics and splits. Exclude baselines copied from other work,
ablations, benchmark variants and modified splits. Never guess missing information.
Inspect every author-owned table cell and include one result per reported split. Use the cell's split label,
even when the caption discusses multiple splits.
For each result use the exact displayed metric, split and model, and the exact numeric token and unit from the
evidence. Set unit to "number" when the excerpt shows a bare number. Use "%" only when printed next to the
score or in the same table column header. The quote must contain
the benchmark, split, model, metric and score together. Copy contiguous text
verbatim, allowing whitespace normalization. For a supplied table preserve its displayed row/header text.
For protocol, copy a short literal phrase that identifies the documented evaluation setup. Include differences
that affect comparability (e.g. external training data, test-time augmentation, prompting or submission track)
in that phrase. If the setup cannot be established, omit the score. Only use "official protocol" if stated
without qualifiers. Set direction only when known from the metric's meaning. Do not convert units.
Return {"results":[{"paper_id":"","source":0,"model":"","metric":"","split":"","protocol":"",
"score":"82.1","unit":"%","direction":"higher","quote":"","protocol_quote":""}]} or {"results":[]}."""
