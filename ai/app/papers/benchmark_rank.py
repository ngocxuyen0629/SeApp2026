"""Selection rules for a bibliography of already verified benchmark papers."""

from collections import Counter
from datetime import date
from math import log1p
import re
from statistics import median

from .benchmark_text import benchmark_pattern

# Use published split sizes when a benchmark's original paper gives only approximate counts.
_PUBLISHED_SPLITS = {
    'gsm8k': (1319,),  # https://huggingface.co/datasets/openai/gsm8k
    # Published paper and reference implementation, respectively.
    'mmlu': (14079, 14042),  # https://arxiv.org/abs/2009.03300 and https://github.com/google-deepmind/gbench/blob/main/docs/evals/mmlu.md
}


def title_key(title):
    return ''.join(char for char in title.casefold() if char.isalnum())


def weighted_order(rows, rankings, graph, nominations):
    ids = {row['external_id'] for row in rows}
    incoming = Counter(cited for citing, refs in graph.items() if citing in ids for cited in set(refs) & ids)
    ranks = [{title_key(title): 1 / (12 + position) for position, title in enumerate(ranking, 1)}
             for ranking in rankings]

    def score(row):
        title = title_key(row['title'])
        return (16 * sum(rank.get(title, 0) for rank in ranks) + 1.4 * len(nominations.get(title, ()))
                + .35 * log1p(incoming[row['external_id']]) + .05 * log1p(row['citation_count'] or 0))

    return sorted(rows, key=score, reverse=True)


def evaluation_passages(row, proof, review, dataset):
    pattern = benchmark_pattern(dataset)
    passages = []
    for source in [proof.get(row['id']), review.get(row['id']), *(row.get('snippets') or [])[:3]]:
        if source:
            text = source['text']
            windows = [text[max(0, hit.start() - 150):hit.end() + 320] for hit in pattern.finditer(text)]
            if windows:
                passages.append(max(windows, key=lambda p: len(re.findall(r'\btest\b|results?|performance|accuracy|\d+[.\d]*%', p, re.I))))
    return list(dict.fromkeys(passages))[:3]


def split_sizes(checks):
    return tuple({int(re.sub(r'\D', '', match)) for check in checks for match in re.findall(
        r'\b(?:test|validation|held[- ]out)\b[^.;]{0,35}?\b([0-9][0-9, ]{1,6})[- ]+'
        r'(?:items?|problems?|questions?|images?|examples?|utterances?|speakers?)\b', check, re.I)})


def _table_match(row, proof, review, dataset, sizes):
    if not sizes:
        return False
    numbers = {style for n in sizes for style in (str(n), f'{n:,}', f'{n:,}'.replace(',', ' '))}
    counts = re.compile(r'(?<![\d.])(?:' + '|'.join(map(re.escape, sorted(numbers))) + r')(?![\d.])')
    dataset_pattern = benchmark_pattern(dataset)
    views = [p['text'] for p in (proof.get(row['id']), review.get(row['id'])) if p and p.get('field') != 'abstract']
    views.extend(p['text'] for p in row.get('snippets', []) if p.get('section') and 'related' not in p['section'].lower())
    for view in views:
        for hit in dataset_pattern.finditer(view):
            window = view[hit.end():hit.end() + 150]
            if re.match(r'\s*-?\s*(?:pro|redux|platinum|symbolic|plus|hard|translated|augmented|c|\.1)\b', window, re.I):
                continue
            for count in counts.finditer(window):
                before = window[:count.start()]
                after = window[count.end():]
                if re.fullmatch(r'\s*[,|(:]\s*', before) and re.match(
                    r'\s*(?:items?|problems?|questions?|images?|examples?|utterances?|speakers?)\b'
                    r'\s*[↑↓|:]*\s*\d{1,3}(?:\.\d+)?\s*%[\s|,;]+\d{1,3}(?:\.\d+)?\s*%', after, re.I
                ):
                    return True
                caption = view[max(0, hit.start() - 22):hit.end() + count.end() + 80]
                if (re.search(r'\btable\s+(?:[0-9]+|[ivx]+)\b', caption, re.I)
                        and re.search(r'\b(?:accuracy|error|PCC|correlation|F1|MSE|scores?|exact matches?)\b', before, re.I)
                        and re.search(r'\b(?:test (?:set|split|problems?|examples?|items?|images?|speakers?|utterances?|questions?)|held[- ]out)\b', caption, re.I)):
                    return True
    return False


def exact_results(rows, proof, review, dataset, checks):
    sizes = _PUBLISHED_SPLITS.get(title_key(dataset)) or split_sizes(checks)
    return sorted((r for r in rows if (r.get('year') or 0) >= date.today().year - 1
                   and _table_match(r, proof, review, dataset, sizes)),
                  key=lambda r: r.get('publication_date') or str(r.get('year') or 0), reverse=True)


def _keywords(text):
    return set(re.findall('[a-z0-9-]+', text.lower())) - {'with', 'from', 'were', 'data', 'using', 'this', 'that', 'level'}


def finish_rank(order, recommendations, proof, review, dataset, task, exact, grades, contribution, shared):
    if len(order) < 20:
        return (order + recommendations)[:20]
    pool = order + recommendations
    year = date.today().year

    def impact(row):
        age = 1 + max(0, year - row['year']) if row.get('year') else 5
        return log1p((row['citation_count'] or 0) / age)

    cutoff = median(impact(row) for row in order[15:20]) + .5
    promoted = sorted((r for r in recommendations if impact(r) >= cutoff), key=impact, reverse=True)[:2]
    base = order[:20-len(promoted)] + promoted
    protected = {row['id'] for row in promoted}
    shared_paper = next((row for row in order[20:] if row['id'] in shared), None)
    if shared_paper and not (shared & {r['id'] for r in base}):
        slot = next(i for i in range(19, 9, -1) if base[i]['id'] not in protected)
        base[slot] = shared_paper
        protected.add(shared_paper['id'])
    protected.update(r['id'] for r in base if r['id'] in shared)
    if exact:
        eligible = exact
        removable = [row for row in reversed(base) if row['id'] not in protected]
    else:
        wanted = {x for x in _keywords(task.split(', excluding ')[0]) if len(x) >= 4}
        prior = {row['id']: i for i, row in enumerate(pool)}
        denominator = max(4, len(wanted))
        dataset_pattern = benchmark_pattern(dataset)

        def weight(row):
            key = row['id']
            evidence = proof.get(key, {})
            passages = evaluation_passages(row, proof, review, dataset)
            exact_window = any(re.search(r'\btest (?:set|split|accuracy)|\bheld[- ]out\b|\bstandard split\b', s, re.I)
                               and re.search(r'\d|accuracy|recall|correlation|error|score', s, re.I) for s in passages)
            relevance = (2.2 * len(_keywords(row['title']) & wanted) + .6 * len(_keywords(row['abstract']) & wanted)) / denominator
            quality = (int(evidence.get('field') == 'table') + bool({'test', 'evaluation'}.intersection(evidence.get('dataset_roles', [])))
                       + bool(evidence.get('metric_values')) + exact_window + .5 * bool(evidence or review.get(key)))
            return (relevance + .5 * bool(dataset_pattern.search(row['title'])) + .5 * quality
                    + .16 * log1p(row['citation_count'] or 0) - .26 * log1p(prior[key]) + .15 * (grades.get(key) == 'result'))

        eligible = sorted((r for r in pool if grades.get(r['id']) in ('result', 'setup') and
                           contribution.get(r['id']) in ('task_method', 'task_application')), key=weight, reverse=True)
        removable = sorted((r for r in reversed(base[10:]) if r['id'] not in protected),
                           key=lambda r: grades.get(r['id']) == 'result')
    kept = {r['id'] for r in base}
    additions = [r for r in eligible if r['id'] not in kept][:min(2, len(removable))]
    removed = {r['id'] for r in removable[:len(additions)]}
    return [r for r in base if r['id'] not in removed] + additions
