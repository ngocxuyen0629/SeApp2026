"""Deterministic, evidence-backed checks for an original benchmark evaluation."""

import re
from unicodedata import normalize

import pymupdf

from ..analysis.fulltext import extract_text
from .benchmark_text import benchmark_pattern


HEADINGS = re.compile(
    r"^[ \t]*(?:\d+(?:\.\d+)*\.?\s+)?"
    r"(?P<heading>(?:related work|introduction|references|bibliography|discussion|conclusions?|"
    r"experiments?|experimental (?:setup|results?|settings?)|results?|evaluation|"
    r"datasets?|data|corpora|methodology|implementation details)\b[^\n]{0,50})[ \t]*$",
    re.IGNORECASE | re.MULTILINE,
)
SKIP = re.compile(r"related work|introduction|references|bibliography|discussion|conclusion", re.I)
TABLE_CAPTION = re.compile(r"\b(?:Table|Tab\.)\s+\d+\b", re.I)
TABLE_RESULTS = re.compile(r"\b(?:results?|performance|scores?|comparison|evaluation|ablation)\b", re.I)
_RESULT_TABLE = re.compile(r'\b(?:performance|comparisons?|results?|outperforms?)\b', re.I)
_REASONING_TRACK = re.compile(
    r'(?:chain[- ]of[- ]thought|tool[- ]integrated|program[- ]aided|standard) (?:reasoning|prompting)', re.I,
)
NUMBER = re.compile(r"(?<![\w-])[+-]?(?:\d+\.\d+|\.\d+|\d+\s*%)(?!\w)", re.I)
CELL_NUMBER = re.compile(r"^[\s*]*(?:[-+]?\d+(?:\.\d+)?|\.\d+)(?:\s*[%*]|\s*±\s*\d+(?:\.\d+)?)?\s*$")
REVIEW_TITLE = re.compile(r"\b(?:literature review|systematic review|a review of|a survey of)\b", re.I)
PRIOR = re.compile(r"\b(?:prior work|previous work|earlier stud(?:y|ies)|other authors|as reported by)\b", re.I)
OWN = re.compile(r"\b(?:we|our|this (?:work|paper|study)|the proposed (?:model|method|approach)|"
                 r"our experiments|experiments (?:were|are) conducted)\b", re.I)
TEST = r"(?:evaluat\w*|test\w*|experiments?|experimental results?|validat\w*)"
TEST_ROLE = r"(?:in[- ]domain test(?:ing)?|test(?:ing)? (?:data|set|split|subset)|evaluation (?:data|set|split))"
SPLIT = re.compile(r"^(train(?:ing)?|dev(?:elopment)?|validation|test(?:ing)?)$", re.I)
SPLIT_ROLE = {"train": "train", "training": "train", "dev": "dev", "development": "dev",
              "validation": "dev", "test": "test", "testing": "test"}
DATASET_PREFIX = r"(?:(?:a|the|an|two|three|public|publicly available|official|open.source|benchmark|datasets?)\s+)*"
EVALUATION_CLAUSE = re.compile(
    rf"\b{TEST}(?:\s+[^.;:]{{0,45}}?)??\s+\b(?:on|using|with)\s+"
    r"(?P<datasets>[^.;]{1,130}?)(?=(?:\b(?:and\s+)?(?:train\w*|fine.tun\w*|using|with)\b|[.;]|$))", re.I
)
_ABSTRACT_SENTENCE = re.compile(r'\S.*?(?:[.!?](?=\s|$)|$)', re.S)
_RESULT_LANGUAGE = re.compile(r'\b(?:achiev\w*|obtain\w*|report\w*|result\w*|evaluat\w*|test|validation)\b', re.I)
_BENCHMARK_VARIANT = re.compile(r'(?:[‐‑–-](?:c|plus|pro|redux|symbolic|platinum|hard)\b|\.\d)', re.I)
_EVALUATION_CAVEAT = re.compile(
    r"\b(?:cross[- ]validation|subset|subsampl\w*|repartition\w*|"
    r"(?:custom|corrupted|modified|synthetic) test (?:set|split)|"
    r"test (?:set|split)(?: of (?:\d{1,3}(?:,\d{3})+|\d+)| used as validation)|"
    r"validation\s*/\s*test)\b", re.I,
)
_IMAGE_CLASSIFICATION = re.compile(r"\b(?:image|object)[ -]+(?:classification|recognition)\b", re.I)
_GENERATION_SCORE = re.compile(r"\b(?:FID|Fr[eé]chet Inception Distance|Inception score|bits/dim)\b", re.I)
_CLASSIFICATION_SCORE = re.compile(
    r"\b(?:classification|recognition|test|top[- ]?[15])\s+(?:accuracy|acc|error)\b|"
    r"\b(?:accuracy|error)\s+(?:for|on)\s+(?:image|object)[ -]+(?:classification|recognition)\b|"
    r"\baccuracy\s*(?:(?:of|is|was)\s+|[:=]\s*)?\d+(?:\.\d+)?\s*%|"
    r"\b\d+(?:\.\d+)?\s*%\s*(?:top[- ]?1\s+)?accuracy\b", re.I,
)


def confirms_author_test_result(name, tasks, metrics, text):
    """Confirm an owned score linked to the named benchmark in the same statement."""
    if not tasks or not metrics or _EVALUATION_CAVEAT.search(text):
        return False
    dataset, metric = verification_dataset(name), abstract_metric_pattern(metrics)
    task = phrase_pattern(tasks)
    qualifiers = r"(?:(?:the|original|official|standard|clean)\s+)*"
    test = rf"{qualifiers}{dataset.pattern}\s+{qualifiers}test\s+(?:set|split)\b"
    number = r"\d+(?:\.\d+)?\s*%?"
    score = rf"(?:{metric.pattern}\s*(?:(?:of|was|is)\s+|[:=]\s*)?{number}|{number}\s*{metric.pattern})"
    report = r"(?:achiev\w*|obtain\w*|report\w*|attain\w*|reach\w*|yield\w*|record\w*)"
    owner = r"\b(?:we|our (?:model|method|system|approach)|the proposed (?:model|method|approach))"
    modifier = r"(?:(?:a|an|top[- ]1|test|classification|image|overall|mean)\s+)*"
    result = re.compile(
        rf"(?:{owner}\s+{report}\s+{modifier}{score}\s+on\s+{test}(?:\s+for\s+{task.pattern})?"
        rf"|we\s+(?:evaluate|test)\s+(?:our|the proposed)\s+[\w -]{{1,90}}\s+on\s+{test}"
        rf",?\s+and\s+(?:we\s+)?{report}\s+{modifier}{score})", re.I,
    )
    return any(
        not PRIOR.search(claim) and task.search(claim)
        and result.fullmatch(claim.rstrip(".!?"))
        for claim in (match.group() for match in _ABSTRACT_SENTENCE.finditer(text))
    )


def has_only_generation_scores(task, text):
    return bool(_IMAGE_CLASSIFICATION.search(task) and _GENERATION_SCORE.search(text)
                and not _CLASSIFICATION_SCORE.search(text))


def phrase_pattern(terms):
    return re.compile(r"(?<!\w)(?:" + "|".join(
        r"[-\s]+".join(re.escape(token) for token in re.split(r"[-\s]+", term)) for term in terms
    ) + r")(?!\w)", re.I)


def abstract_metric_pattern(terms):
    # The plan can spell out a metric even when the paper uses its abbreviation.
    aliases = [alias for term in terms for alias in re.findall(r'\(([^()]+)\)', term)]
    return phrase_pattern([*terms, *aliases])


def abstract_excerpt(abstract, dataset, metric, limit):
    if len(abstract) <= limit:
        return abstract
    candidates = []
    for sentence in _ABSTRACT_SENTENCE.finditer(abstract):
        for hit in dataset.finditer(sentence.group()):
            offset = sentence.start() + hit.start()
            end = sentence.start() + hit.end()
            text = abstract[max(sentence.start(), offset - 220):min(sentence.end(), end + 220)]
            has_metric = bool(metric.search(text))
            score = (not _BENCHMARK_VARIANT.match(abstract, end),
                     has_metric and bool(NUMBER.search(text)), bool(_RESULT_LANGUAGE.search(text)),
                     has_metric, bool(OWN.search(text)))
            candidates.append((score, sentence.start(), sentence.end(), offset))
    if not candidates:
        return abstract[:limit]
    _, start, end, offset = max(candidates, key=lambda candidate: candidate[0])
    if end - start <= limit:
        start -= (limit - (end - start)) // 3
    else:
        start = offset - limit // 2
    start = min(max(start, 0), len(abstract) - limit)
    return abstract[start:start + limit].strip()


def result_sections(text):
    headings = list(HEADINGS.finditer(text))
    for index, heading in enumerate(headings):
        if SKIP.match(heading["heading"]):
            continue
        end = headings[index + 1].start() if index + 1 < len(headings) else len(text)
        yield " ".join(text[heading.end():end].split())


def verification_dataset(name, *, literal=False):
    pattern = benchmark_pattern(name, literal=literal).pattern
    if not literal and name.casefold() == "speechocean762":
        pattern = f"(?:{pattern}|(?<!\\w)SpeechOcean(?!\\w))"
    return re.compile(pattern + r"(?!\+|[-‐‑–]\s*plus\b)", re.I)


def roles_in_tables(tables, dataset):
    roles = set()
    for table in tables:
        if not re.search(r"\b(?:data(?:set)?|corpus|corpora)\b", table["caption"], re.I):
            continue
        for names, splits in zip(table["rows"], table["rows"][1:]):
            if not any(SPLIT.fullmatch(str(word or "").strip()) for word in splits):
                continue
            current = ""
            for name, split in zip(names, splits):
                current = name or current
                role = SPLIT_ROLE.get(str(split or "").strip().casefold())
                if role and dataset.search(str(current)):
                    roles.add(role)
    return roles


def linked_table_result(table, dataset, metric, model_name):
    caption = table["caption"]
    rows = [[str(cell or "") for cell in row] for row in table["rows"]]
    if not rows or not (metric.search(caption) or any(metric.search(" ".join(row)) for row in rows[:3])):
        return None
    metric_columns = {}
    for header in rows[:3]:
        for index, value in enumerate(header):
            if match := metric.search(value):
                metric_columns[index] = match.group()

    def proof(header, row, values):
        return {"text": " | ".join(header) + "\n" + " | ".join(row), "metric_values": values}

    def metric_values(row):
        return {name: row[index] for index, name in metric_columns.items()
                if index < len(row) and CELL_NUMBER.fullmatch(row[index])}

    def prefer_authors(candidates):
        return sorted(candidates, key=lambda row: not row or not (
            re.search(r"\b(?:ours|our model|proposed)\b", row[0], re.I) or
            (bool(model_name) and model_name.casefold() in row[0].casefold())
        ))

    for index, row in enumerate(rows):
        for column, cell in enumerate(row):
            if not dataset.search(cell):
                continue
            values = metric_values(row)
            if values:
                return proof(rows[0], row, values)
            if index < 3:
                for data in prefer_authors(rows[index + 1:]):
                    if len(data) > column and CELL_NUMBER.fullmatch(data[column]):
                        label = metric_columns.get(column)
                        if label is None and (caption_metric := metric.search(caption)):
                            label = caption_metric.group()
                        if label:
                            return proof(row, data, {label: data[column]})
    names_in_cells = any(dataset.search(cell) for row in rows for cell in row)
    if (dataset.search(caption + " " + table.get("scope", "")) and not names_in_cells and
            TABLE_RESULTS.search(caption)):
        for row in prefer_authors(rows[1:]):
            if values := metric_values(row):
                return proof(rows[0], row, values)
    return None


def verify_evidence(name, tasks, metrics, title, text, tables=(), *, field="experiments"):
    if REVIEW_TITLE.search(title):
        return None
    dataset, task, metric = verification_dataset(name), phrase_pattern(tasks), phrase_pattern(metrics)
    text = normalize("NFKC", text)
    sections = (" ".join(text.split()),) if field == "abstract" else tuple(result_sections(text))
    roles = roles_in_tables(tables, dataset)
    if any(re.search(rf"{dataset.pattern}\s+(?:as\s+)?train(?:ing)?\s+(?:data|split|set)", section, re.I)
           for section in sections):
        roles.add("train")
    verified_roles = [role for role in ("train", "dev", "test") if role in roles or role == "test"]
    model_name = title.split(":", 1)[0] if ":" in title and len(title.split(":", 1)[0]) <= 30 else None
    for table in tables:
        if not task.search(title + " " + table["caption"]):
            continue
        if row := linked_table_result(table, dataset, metric, model_name):
            return {"field": "table", "page": table["page"], "dataset_roles": verified_roles,
                    "metric_values": row["metric_values"], "text": table["caption"] + "\n" + row["text"]}

    dataset_ref = dataset.pattern
    training_only = re.compile(
        rf"{dataset_ref}\s+(?:(?:data(?:set)?|corpus)\s+)?(?:as|for)\s+(?:pre[- ]?)?train\w*", re.I)
    association = re.compile(
        rf"\b{TEST}(?:\s+(?:our|the|proposed|model|method|approach|performance|us|system|models|tasks?|"
        rf"experiments?|were|is|are|conducted|performed|based)){{0,8}}\s+(?:on|using|with)\s+"
        rf"(?:the\s+|public(?:ly available)?\s+|official\s+)*{dataset_ref}"
        rf"|{dataset_ref}(?:\s+(?:data(?:set)?|corpus|for|is|was|used|serves|as|both|the|"
        rf"training|and|our|official)){{0,8}}\s+{TEST_ROLE}"
        rf"|{dataset_ref}\s+(?:training\s+(?:data|set|split)\b)[^.;]{{0,80}}"
        rf"\band\s+evaluat\w*\s+on\s+(?:its|the)\s+(?:official\s+)?test\s+(?:set|split)",
        re.I,
    )
    for section in sections:
        for match in dataset.finditer(section):
            # A sentence window makes a training-only mention in a different sentence insufficient.
            start = section.rfind(". ", 0, match.start()) + 1
            end = section.find(". ", match.end())
            sentence = section[start:end if end != -1 else len(section)].strip()
            context = section[max(0, match.start() - 180):match.end() + 420]
            if PRIOR.search(sentence) or training_only.search(sentence) or not task.search(title + " " + context):
                continue
            listed_for_test = any(dataset.search(clause["datasets"]) for clause in EVALUATION_CLAUSE.finditer(sentence))
            if (association.search(sentence) or listed_for_test) and (
                    field != "abstract" or OWN.search(context) or metric.search(context)):
                return {"field": field, "dataset_roles": verified_roles, "text": context.strip()}
            result = re.search(rf"(?:\bon\s+{DATASET_PREFIX}{dataset_ref}|{dataset_ref}\s+test\s+(?:set|split))",
                               sentence, re.I)
            if result and OWN.search(sentence) and metric.search(sentence) and NUMBER.search(sentence):
                return {"field": field, "dataset_roles": verified_roles, "text": context.strip()}
    return None


def _duplicate_column_scopes(grid, index, headers):
    labels = [cell[2].casefold() for cell in headers]
    duplicates = {position for position, label in enumerate(labels) if position and labels.count(label) > 1}
    if not duplicates:
        return {}
    header_y = grid[index][0]
    for y, cells in reversed(grid[:index]):
        if header_y - y > 23:
            break
        aligned = {}
        for left, edge, label in cells:
            position = min(duplicates, key=lambda i: abs(headers[i][0] + headers[i][1] - left - edge))
            if headers[position][0] <= (left + edge) / 2 <= headers[position][1]:
                aligned.setdefault(position, []).append(label)
        if len(aligned) > 1:
            return {str(i): aligned[i][0] if len(aligned.get(i, [])) == 1 else None for i in sorted(duplicates)}
    return dict.fromkeys(str(i) for i in sorted(duplicates))


def read_caption_table(page, caption, captions, dataset, metric, *, row_gap=18):
    """Recover a nearby rectangular table from positioned text."""
    x0, y0, x1, y1, label, *_ = caption
    columns_boundary = page.rect.width / 2
    parallel_caption = any(other[0] >= columns_boundary and abs(other[1] - y0) < 120 for other in captions)
    right = columns_boundary if x1 < columns_boundary and parallel_caption else page.rect.width
    left_edge = columns_boundary if x0 >= columns_boundary else 0
    adjacent = [other for other in captions if left_edge <= other[0] < right]
    top = max([y0 - 320, *(b[3] for b in adjacent if b[3] < y0)])
    bottom = min([y1 + 320, *(b[1] for b in adjacent if b[1] > y1)])
    words = [word for word in page.get_text("words")
             if max(left_edge, x0 - 60) <= word[0] < right and (top <= word[1] < y0 or y1 <= word[1] <= bottom)]
    lines = []
    for word in sorted(words, key=lambda value: ((value[1] + value[3]) / 2, value[0])):
        y = (word[1] + word[3]) / 2
        if not lines or y - lines[-1][0] > 3:
            lines.append((y, []))
        lines[-1][1].append(word)
    for above in (True, False):
        nearby = [(y, line) for y, line in lines if (y < y0 if above else y > y1)]
        grid = []
        for y, line in nearby:
            cells = []
            for left, _, edge, _, value, *_ in sorted(line, key=lambda item: item[0]):
                if cells and left - cells[-1][1] < 9:
                    cells[-1] = (cells[-1][0], edge, cells[-1][2] + " " + value)
                else:
                    cells.append((left, edge, value))
            if len(cells) > 1:
                grid.append((y, cells))
        if re.search(r"\b(?:data(?:set)? summary|corpus statistics)\b", label, re.I):
            for (_, names), (_, splits) in zip(grid, grid[1:]):
                if len(splits) < 2 or not all(SPLIT.fullmatch(value) for _, _, value in splits):
                    continue
                aligned = [min(names, key=lambda header: abs((header[0] + header[1] - left - edge) / 2))[2]
                           for left, edge, _ in splits]
                return {"page": page.number + 1, "caption": " ".join(label.split()),
                        "rows": [aligned, [value for _, _, value in splits]]}
        for index, (header_y, headers) in enumerate(grid[:-1]):
            header_text = " ".join(value for _, _, value in headers)
            if not (metric.search(header_text) or dataset.search(header_text)):
                continue
            nearby_headings = [word for y, line in lines if header_y - 17 <= y < header_y
                               for word in line]
            scope = " ".join(value[4] for value in sorted(nearby_headings, key=lambda value: value[0]))
            if metric.search(header_text) and metric.search(headers[0][2]):
                labels = [word for word in nearby_headings
                          if word[2] < headers[0][0] - 8 and word[4].casefold() in {"candidate", "model", "method"}]
                if labels:
                    left, _, edge, _, value, *_ = labels[-1]
                    headers = [(left, edge, value), *headers]
            rows = [[value for _, _, value in headers]]
            centers = [(left + edge) / 2 for left, edge, _ in headers]
            previous_y = header_y
            for y, cells in grid[index + 1:]:
                if y - previous_y > row_gap or not any(CELL_NUMBER.fullmatch(value) for _, _, value in cells):
                    break
                row = [""] * len(headers)
                for left, edge, value in cells:
                    position = min(range(len(headers)), key=lambda index: abs(centers[index] - (left + edge) / 2))
                    row[position] = (row[position] + " " + value).strip()
                rows.append(row)
                previous_y = y
            if len(rows) > 1:
                table = {"page": page.number + 1, "caption": " ".join(label.split()), "scope": scope, "rows": rows}
                if scopes := _duplicate_column_scopes(grid, index, headers):
                    table["column_scopes"] = scopes
                return table
    return None


def read_pdf_structure(pdf, name, metrics):
    """Extract readable text and structured result tables with page numbers."""
    text = extract_text(pdf)
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        tables = read_document_tables(document, (page.get_text() for page in document), name, metrics)
    return text, tables


def read_document_tables(document, page_texts, name, metrics, *, literal=False):
    dataset, metric = verification_dataset(name, literal=literal), phrase_pattern(metrics)
    tables = []
    for page, page_text in zip(document, page_texts, strict=True):
        if not TABLE_CAPTION.search(page_text) or not (dataset.search(page_text) or metric.search(page_text)):
            continue
        captions = [block for block in page.get_text("blocks") if TABLE_CAPTION.match(" ".join(block[4].split()))]
        for caption in captions:
            if table := read_caption_table(page, caption, captions, dataset, metric):
                tables.append(table)
    return tables


def positioned_table_lines(page):
    lines = []
    for word in sorted(page.get_text('words'), key=lambda word: (word[1] + word[3], word[0])):
        y = (word[1] + word[3]) / 2
        if not lines or y - lines[-1][0] > 3:
            lines.append((y, []))
        lines[-1][1].append(word)
    for _, line in lines:
        line.sort(key=lambda word: word[0])
    return lines


def benchmark_column_measurements(page, text, plan, title):
    """Locate exact cells under dataset headers when the table lacks a split column."""
    dataset = verification_dataset(plan.name, literal=plan.exact_benchmark_name)
    if not dataset.search(text) or not TABLE_CAPTION.search(text):
        return []
    lines = positioned_table_lines(page)
    captions = [block for block in page.get_text('blocks') if TABLE_CAPTION.match(block[4].strip())]
    title_key = ' '.join(re.findall(r'\w+', title.casefold()))
    family = title_key.split()[0] if title_key else ''
    measurements = []
    for index, (y, line) in enumerate(lines):
        benchmark_columns = [word for word in line if dataset.fullmatch(word[4])]
        if len(benchmark_columns) != 1:
            continue
        benchmark = benchmark_columns[0]
        columns = [word for word in line if word[0] > benchmark[0] + 20 and re.fullmatch(r'[A-Z][\w-]+', word[4])]
        headings = [word for header_y, row in lines[max(0, index - 2):index + 1] if abs(y - header_y) < 23
                    for word in row if word[0] < benchmark[0] - 18 and word[4].casefold() in {'model', 'prompting'}]
        if not columns or not headings:
            continue
        if not captions:
            continue
        caption = min(captions, key=lambda block: min(abs(block[1] - y), abs(block[3] - y)))
        label = ' '.join(caption[4].split())
        if not _RESULT_TABLE.search(label) or re.search(r'\bablation\b|\bcorrupt(?:ed|ion|ions)\b', label, re.I):
            continue
        above = y < caption[1]
        end = caption[1] if above else min(
            [y + 380, *(block[1] for block in captions if block[1] > y)],
        )
        prompt_x = next((word[0] for word in headings if word[4].casefold() == 'prompting'), None)
        prior_model = ''
        caption_tracks = {match.casefold(): match for match in _REASONING_TRACK.findall(label)}
        protocol = next(iter(caption_tracks.values())) if len(caption_tracks) == 1 else ''
        for row_y, row in lines[index + 1:]:
            if row_y >= end:
                break
            labels = [word[4] for word in row if word[0] < benchmark[0] - 9]
            left = ' '.join(labels)
            line_text = ' '.join(word[4] for word in row)
            if _REASONING_TRACK.fullmatch(line_text):
                protocol = line_text
            score = next((word[4] for word in row if abs(word[0] - benchmark[0]) <= 11
                          and re.fullmatch(r'[+-]?\d+(?:\.\d+)?%?', word[4])), '')
            if not score:
                continue
            if prompt_x is not None:
                model = ' '.join(word[4] for word in row if word[0] < prompt_x - 7)
                if model:
                    prior_model = f'{prior_model} {model}'.strip() if model.startswith('(') else model
                variant = ' '.join(word[4] for word in row if prompt_x - 7 <= word[0] < benchmark[0] - 9)
                variant_key = ' '.join(re.findall(r'\w+', variant.casefold()))
                if len(variant_key) < 8 or not title_key.startswith(variant_key + ' '):
                    continue
                model, setup = prior_model, variant
            elif len(family) >= 5 and re.match(rf'{re.escape(family)}\b', left, re.I):
                model, setup = left, protocol
            else:
                continue
            if not model or not setup:
                continue
            metric = 'accuracy' if re.search(r'\baccuracy\b', label, re.I) else 'reported score'
            unit = '%' if score.endswith('%') or re.search(r'\baccuracy\s*\(\s*%\s*\)', label, re.I) else 'number'
            measurements.append({'model': model, 'protocol': setup, 'metric': metric, 'unit': unit,
                                 'score': score.removesuffix('%'), 'page': page.number + 1})
    return measurements
