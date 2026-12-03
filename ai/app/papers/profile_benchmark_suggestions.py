"""Discover and verify benchmarks for a confirmed research profile."""

import asyncio
import logging
import re
from dataclasses import dataclass

import httpx
from pydantic import BaseModel, Field

from ..core.config import settings
from ..core.llm.factory import create_chat_model
from . import profile_benchmark_sources as sources
from .benchmark_web import UpstreamFailure, decide as _decide, search as _search

log = logging.getLogger(__name__)
_FIELDS = {'research_problem': 'researchProblem', 'context': 'context', 'outcome_measure': 'outcomeMeasure'}
_CRITERIA = ('paper', 'task', 'data', 'metric')
_TASK_MATCH_THRESHOLD = 0.55
_SPLITS = (
    re.compile(r'\b(?:val(?:idation)?|dev(?:elopment)?)\b', re.I),
    re.compile(r'\btest(?:ing)?\b', re.I),
    re.compile(r'\btrain(?:ing)?\b', re.I),
)


class ProfileBenchmarkRequest(BaseModel):
    fields: dict[str, object] = Field(max_length=40)

    def confirmed_profile(self):
        profile = {}
        for field, alias in _FIELDS.items():
            value = self.fields.get(field, self.fields.get(alias))
            if isinstance(value, dict):
                value = (value.get('value') if value.get('status') == 'CONFIRMED'
                         and not value.get('deferred') and not value.get('not_applicable') else None)
            if not isinstance(value, str) or not value.strip() or len(value) > 5000:
                if field == 'research_problem':
                    return None
                value = ''
            profile[field] = value.strip()
        return profile


class ProfileBenchmarkQuote(BaseModel):
    url: str
    quote: str


class ProfileBenchmarkEvidence(BaseModel):
    task: ProfileBenchmarkQuote
    data: ProfileBenchmarkQuote | None = None
    metric: ProfileBenchmarkQuote | None = None


class ProfileBenchmarkSuggestion(BaseModel):
    name: str
    originalPaperUrl: str
    reason: str
    evidence: ProfileBenchmarkEvidence


def configured():
    return bool(settings.tavily_api_key and settings.tavily_api_key.get_secret_value()
                and settings.llm_base_url and settings.llm_api_key and settings.llm_api_key.get_secret_value())


def _numbered(results):
    return [{'rank': i, **row} for i, row in enumerate(results, 1)]


def _result_urls(results):
    return list(dict.fromkeys(row['url'] for row in results if sources.public_web_url(row['url'])))


async def _task_matches(model, profile, results):
    verdict = await _decide(
        model,
        'Estimate the probability that each result discusses a task relevant to the confirmed research problem. '
        'Make a quick judgment from the title and snippet. Return {scores: [{rank, probability}]} with one '
        'numeric probability from 0 to 1 for each rank. A paper applying a benchmark, a comparison, a dataset '
        'page or an original paper can all qualify. Use specific overlap in the task and environment. '
        'Missing split or metric details are weak evidence, not a reason to reject a relevant task.',
        {'profile': profile, 'results': _numbered(results)},
    )
    scores = {}
    for score in _objects(verdict.get('scores')):
        rank, probability = score.get('rank'), score.get('probability')
        if type(rank) is int and 1 <= rank <= len(results) and type(probability) in (int, float):
            if 0 <= probability <= 1:
                scores[rank] = probability
    log.info('Profile benchmark task probabilities by Tavily rank: %s', scores)
    return [results[rank - 1] for rank in sorted(scores, key=scores.get, reverse=True)
            if scores[rank] >= _TASK_MATCH_THRESHOLD]


def _objects(value):
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


@dataclass(frozen=True)
class _Candidate:
    name: str
    document: sources.Document
    cited_title: str
    introduced_here: bool


async def _extract(model, profile, docs):
    if not docs:
        return []
    inputs = [{'id': i, 'url': doc.url, 'scholarlyPublication': doc.paper,
               'excerpts': [*sources.evidence_windows(doc, '', profile)[:10], doc.text[-8500:]]}
              for i, doc in enumerate(docs)]
    verdict = await _decide(
        model,
        'Extract every distinct benchmark or named evaluation dataset relevant to the confirmed task from '
        'these downloaded sources. Include benchmarks the sources introduce, evaluate on, or describe for '
        'the same task. Do not list splits of a benchmark separately. Exclude training-only datasets, '
        'methods, models, and baselines used only for an ablation. Match core inputs and outputs: '
        'a related benchmark that changes the task or adds a required input modality does not qualify. Return '
        '{benchmarks: [{name, doc, quote, cited_title, introduced_here}]}. Use the short name present in the source. '
        'Copy a short exact quote from an excerpt including that name. If the source cites the original '
        'publication for this benchmark, copy its exact title from the references as cited_title. '
        'A Tavily snippet can identify a benchmark to investigate even when its page was unavailable. '
        'Otherwise set cited_title to null. Set introduced_here true only if this scholarly source itself '
        'introduces the exact benchmark and its task. Use the integer document id.',
        {'profile': profile, 'documents': inputs},
    )
    candidates = {}
    for item in _objects(verdict.get('benchmarks')):
        name, index, quote = item.get('name'), item.get('doc'), item.get('quote')
        if (not isinstance(name, str) or not 2 <= len(name.strip()) <= 100
                or type(index) is not int or not 0 <= index < len(docs) or not isinstance(quote, str)):
            continue
        name, quote = sources.flatten(name), sources.flatten(quote)
        if not re.search(r'(?<!\w)' + re.escape(name) + r'(?!\w)', quote, re.I):
            continue
        if not any(quote in window for window in inputs[index]['excerpts']):
            continue
        doc = docs[index]
        cited = item.get('cited_title')
        title = sources.flatten(cited) if isinstance(cited, str) else ''
        if not (8 <= len(title) <= 220 and title.casefold() in doc.text.casefold()):
            title = ''
        key = name.casefold()
        candidate = _Candidate(name, doc, title, doc.paper and item.get('introduced_here') is True)
        previous = candidates.get(key)
        if previous is None or (candidate.introduced_here, bool(title)) > (
                previous.introduced_here, bool(previous.cited_title)):
            candidates[key] = candidate
    return list(candidates.values())


async def _download(read, results, *, exclude=()):
    excluded = {sources.source_key(url) for url in exclude}
    urls = [url for url in _result_urls(results) if sources.source_key(url) not in excluded]
    loaded = await asyncio.gather(*(read(url) for url in urls))
    return list({doc.url: doc for doc in loaded if doc and doc.text}.values())


async def _verify(model, profile, name, docs):
    documents = [doc for doc in docs if doc.text]
    if not any(doc.paper for doc in documents):
        return None
    inputs = [{'id': i, 'url': doc.url, 'scholarlyPublication': doc.paper,
               'excerpts': sources.evidence_windows(doc, name, profile)} for i, doc in enumerate(documents)]
    verdict = await _decide(
        model,
        'Verify that this exact benchmark is relevant to the requested task. Use only the original or '
        'official material produced by the benchmark authors, never a third-party summary, downstream paper, or '
        'other benchmark. Return {paper, task, data, metric, reason}. Each of the four criteria is null or '
        '{doc, quote}, where doc is the integer id and quote is a short contiguous verbatim passage copied from '
        'one excerpt, preserving case, punctuation, mathematical operators and spelling. The original paper must '
        'be a scholarlyPublication source that introduced the exact benchmark. Cite a title or explicit introduction. '
        'Task must quote the same original paper and show the benchmark evaluates the requested kind of input '
        'and output. Set task to null if the benchmark requires a materially different input or output. '
        'A paper that merely uses the benchmark or mentions it in the references does not establish its origin. '
        'An original dataset paper describing a different task also does not establish the origin of a later evaluation. '
        'Data, split and metric are optional details: '
        'set data or metric to null if the sources do not support the requested details. An unspecified profile '
        'field does not constrain suitability. Official scoring code can establish a metric. If the profile '
        'requires a split, metric evidence must be applicable to that split. Write the reason in concise Vietnamese '
        'explaining task fit. Avoid claims about data or metrics unless explicitly supported.',
        {'profile': profile, 'candidate': name, 'documents': inputs},
    )
    evidence = {}
    for criterion in _CRITERIA:
        bit = verdict.get(criterion)
        if not isinstance(bit, dict):
            continue
        index, quote = bit.get('doc'), bit.get('quote')
        if type(index) is not int or not 0 <= index < len(documents) or not isinstance(quote, str):
            continue
        quote = sources.flatten(quote)
        doc = documents[index]
        if (not 8 <= len(quote) <= 1200 or criterion == 'paper' and not doc.paper
                or not any(quote in window for window in inputs[index]['excerpts'])):
            continue
        evidence[criterion] = ProfileBenchmarkQuote(url=doc.url, quote=quote)
    reason = verdict.get('reason')
    if 'paper' not in evidence or 'task' not in evidence or not isinstance(reason, str) or not reason.strip():
        return None
    paper = evidence.pop('paper')
    if evidence['task'].url != paper.url:
        return None
    return ProfileBenchmarkSuggestion(name=name, originalPaperUrl=paper.url, reason=reason.strip()[:1200],
                                      evidence=ProfileBenchmarkEvidence(**evidence))


async def _complete_metric(model, profile, suggestion, docs, read, deadline):
    measure = profile['outcome_measure']
    if not measure or suggestion.evidence.metric:
        return suggestion
    name = suggestion.name

    async def find():
        original = next(doc for doc in docs if doc.url == suggestion.originalPaperUrl)
        task = re.sub(r'^(?:compare|evaluate|assess)\s+', '', sources.flatten(profile['research_problem']), flags=re.I)
        results = await _search(
            f'{name} {task[:100]} {sources.flatten(measure)[:75]} official evaluation script repository',
        )
        code_results = [row for row in results
                        if sources.evaluation_code(row['url']) or sources.code_repository(row['url'])]
        evaluators = await _download(read, code_results or results, exclude=[original.url])
        repositories = [{'url': doc.url, 'description': doc.text[-4200:]} for doc in evaluators
                        if sources.code_repository(doc.url)]
        code = [doc for doc in evaluators if sources.evaluation_code(doc.url)]
        if not code and evaluators:
            hints = [{'url': doc.url, 'text': doc.text[:2000],
                      'filenames': list(dict.fromkeys(link.url.rsplit('/', 1)[-1] for link in doc.links
                                                      if sources.evaluation_code(link.url)))[:20]}
                     for doc in evaluators]
            decision = await _decide(
                model, 'Write one Tavily query to find the exact first-party evaluation script for this metric. '
                'Use a matching filename and repository name when known, including raw source code as a keyword. '
                'Return {query} or null if no query is possible. Do not provide a URL.',
                {'metric_search': {'benchmark': name, 'task': task, 'measure': measure}, 'sources': hints},
            )
            query = decision.get('query')
            if isinstance(query, str) and 5 <= len(query.strip()) <= 300 and not re.search(r'https?://', query, re.I):
                followup = await _search(sources.flatten(query))
                code = await _download(read, [row for row in followup if sources.evaluation_code(row['url'])])
        if not code:
            return suggestion
        inputs = [{'id': i, 'url': doc.url, 'excerpts': sources.evidence_windows(doc, name, profile)}
                  for i, doc in enumerate(code)]
        verdict = await _decide(
            model,
            'Verify the exact requested metric using a scoring script maintained by the benchmark authors. '
            'Use the introducing paper and its project links to identify the authors, and the project, '
            'repository and script to verify provenance. Reject forks and third-party implementations. '
            'Return {metric, reason}. The metric is null or {doc, quote, split_quote}, with doc set to '
            'the integer id shown beside the script. Cite a short exact '
            'quote from the script showing the calculation or aggregation. If a split is requested, also '
            'copy an exact excerpt from the same script that shows the executed split or explicitly says '
            'the script supports it. Prefer the ground-truth path or split argument when available. '
            'The reason is a concise revised Vietnamese explanation of task fit and the new metric evidence, or null.',
            {'metric_check': {'profile': profile, 'benchmark': name, 'original': original.url,
                              'paper_excerpt': original.text[:1700],
                              'previous_reason': suggestion.reason, 'repositories': repositories},
             'documents': inputs},
        )
        proof = verdict.get('metric')
        if not isinstance(proof, dict):
            return suggestion
        index, quote, split_quote = proof.get('doc'), proof.get('quote'), proof.get('split_quote')
        if isinstance(index, str):
            index = next((item['id'] for item in inputs if item['url'] == index), None)
        if type(index) is not int or not 0 <= index < len(inputs) or not isinstance(quote, str):
            return suggestion
        url, windows = inputs[index]['url'], inputs[index]['excerpts']
        quote = sources.flatten(quote)
        if not sources.evaluation_code(url) or not 8 <= len(quote) <= 1200 or not any(quote in w for w in windows):
            return suggestion
        required = [split for split in _SPLITS if split.search(measure)]
        if required:
            split_quote = sources.flatten(split_quote) if isinstance(split_quote, str) else ''
            if not all(split.search(split_quote) for split in required) or not any(split_quote in w for w in windows):
                return suggestion
        suggestion.evidence.metric = ProfileBenchmarkQuote(url=url, quote=quote)
        if isinstance(reason := verdict.get('reason'), str) and reason.strip():
            suggestion.reason = reason.strip()[:1200]
        return suggestion

    try:
        async with asyncio.timeout_at(min(asyncio.get_running_loop().time() + 27, deadline - 0.5)):
            return await find()
    except (TimeoutError, UpstreamFailure):
        log.info('Optional evaluator lookup did not finish for %s', name)
        return suggestion


async def _resolve(model, profile, candidate, docs, read, deadline=float('inf')):
    name, cited_title = candidate.name, candidate.cited_title
    related = [doc for doc in docs if doc is candidate.document or name.casefold() in doc.text.casefold()]
    related.sort(key=lambda doc: doc is not candidate.document)
    if candidate.introduced_here and (verified := await _verify(model, profile, name, related)):
        return await _complete_metric(model, profile, verified, related, read, deadline)

    task = sources.flatten(profile['research_problem'])[:110]
    query = f'"{cited_title}" {name}' if cited_title else f'"{name}" original paper official dataset {task}'
    found = await _download(read, await _search(query), exclude=[doc.url for doc in related])
    related.extend(found)
    if (found or not candidate.introduced_here) and (verified := await _verify(model, profile, name, related)):
        return await _complete_metric(model, profile, verified, related, read, deadline)
    return None


async def suggest(profile):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 87
    async with asyncio.timeout(90):
        model = create_chat_model(max_tokens=4000, timeout=25)
        result = await _decide(
            model,
            'Write one concise descriptive English web search query for locating a research benchmark dataset '
            'or suite. Use only the task, data context and measurement in the profile. Exclude all names and '
            'acronyms of benchmarks, datasets, papers, repositories, or projects, including any supplied by the '
            'profile. Keep the task and its most distinctive data or environment details in the query, including '
            'explicit examples such as website domains. Include split or scoring when it helps distinguish the benchmark. '
            'Do not add unsupported details. Return {query}.',
            profile,
        )
        query = result.get('query')
        if not isinstance(query, str) or not 5 <= len(query.strip()) <= 300 or re.search(r'https?://', query, re.I):
            raise UpstreamFailure('Benchmark model produced an invalid query')
        async with httpx.AsyncClient(timeout=6, trust_env=False,
                                     limits=httpx.Limits(max_keepalive_connections=0)) as client:
            reads = {}
            fetch_slots = asyncio.Semaphore(10)

            async def fetch(url):
                async with fetch_slots:
                    return await sources.read(client, url)

            async def read(url):
                key = sources.source_key(url)
                if key not in reads:
                    reads[key] = asyncio.create_task(fetch(url))
                return await reads[key]

            task = sources.flatten(profile['research_problem'])[:110]
            context = sources.flatten(profile['context'])[:90]
            fallback = sources.flatten(f'{task} {context} official dataset original benchmark paper')
            docs, candidates, leads = [], [], []
            for lookup in dict.fromkeys((sources.flatten(query), fallback)):
                results = await _search(lookup)
                if not results:
                    continue
                matches = await _task_matches(model, profile, results)
                loaded = await _download(read, matches, exclude=[doc.url for doc in docs])
                docs = list({doc.url: doc for doc in [*docs, *loaded] if doc and doc.text}.values())
                leads.extend(sources.Document(row['url'], sources.flatten(f'{row["title"]} {row["content"]}'),
                                             [], False)
                             for row in matches if sources.public_web_url(row['url']))
                candidates = await _extract(model, profile, [*docs, *leads])
                if candidates:
                    break
            if not candidates:
                return []
            # Process the whole extracted set within the existing HTTP request budget.
            tasks = [asyncio.create_task(_resolve(model, profile, candidate, docs, read, deadline))
                     for candidate in candidates]
            try:
                done, pending = await asyncio.wait(tasks, timeout=max(0, deadline - loop.time()))
            finally:
                for task in tasks:
                    if not task.done():
                        task.cancel()
                outcomes = await asyncio.gather(*tasks, return_exceptions=True)

            verified, failures = [], []
            for task, outcome in zip(tasks, outcomes):
                if isinstance(outcome, UpstreamFailure):
                    failures.append(outcome)
                    log.warning('Benchmark citation verification failed: %s', outcome)
                elif task in done:
                    if isinstance(outcome, BaseException):
                        raise outcome
                    if outcome:
                        verified.append(outcome)
            if not verified:
                if pending:
                    raise TimeoutError
                if failures:
                    raise failures[0]
            log.info('Profile benchmark lookup: verified=%d candidates=%d pending=%d',
                     len(verified), len(candidates), len(pending))
            return verified
