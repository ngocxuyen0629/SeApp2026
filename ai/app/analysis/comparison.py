"""Build grounded comparison reports from the selected M3 cache entries."""

import asyncio
from dataclasses import asdict
import json
from time import perf_counter

from fastapi import HTTPException
from openai import APIConnectionError

from ..core.errors import ApiProblem
from ..core.fulltext_cache import lookup_document
from ..core.llm.factory import create_chat_model
from ..workspace_report import ReportRequest, write_report
from .code_mode import author_attribution, benchmark_read_options, compare_tables, protocol_reads
from .protocol_evidence import MAPILLARY, NO_EXTERNAL_DATA, requested_cohorts
from .schemas import CompareRequest


def score_payload(rows, documents):
    evidence = []
    for row in rows:
        document = documents.get(row.paper)
        if document and 1 <= row.table <= len(document.tables):
            table = document.tables[row.table - 1]
            for cells in table["rows"][1:]:
                if not cells or " | ".join(cells) != row.quote:
                    continue
                owned = author_attribution(cells[0], table["caption"], document.text)
                if owned and owned[0] == row.model:
                    source = {"paper": row.paper, "source_url": document.source_url, "quote": row.quote,
                              "authorship_quote": owned[1], "caption": table["caption"],
                              "page": table.get("page"), "table": row.table}
                    if row.protocol_quote:
                        source["protocol_quote"] = row.protocol_quote
                    evidence.append(source)
                    break
    return {
        "rows": [{key: value for key, value in asdict(row).items() if key not in {"quote", "protocol_quote"}} for row in rows],
        "evidence": evidence,
    }


async def write_commentary(question, payload):
    columns = ("model", "benchmark", "metric", "split", "protocol", "score", "rank")
    lines = ["| " + " | ".join((*columns, "evidence")) + " |",
             "| " + " | ".join("---" for _ in range(len(columns) + 1)) + " |"]
    sources = {}
    for index, (row, source) in enumerate(zip(payload["rows"], payload["evidence"], strict=True), 1):
        ref = f"E{index}"
        sources[ref] = source
        values = {**row, "score": f"{row['score']}{'%' if row['unit'] == '%' else ''}"}
        cells = [" ".join(str(values[key]).split()).replace("|", r"\|") for key in columns]
        lines.append("| " + " | ".join((*cells, f"[{ref}]")) + " |")
    table = "\n".join(lines)
    instruction = """
Write brief Vietnamese commentary for the verified comparison. Give one short sentence on its own line per
result. Each sentence must include the exact model label, metric, literal split (test or validation), score and
unit together, and just that row's citation [E#]. Copy the score exactly as printed in the comparison table.
Use every evidence ID once. You may describe its rank or protocol. Omit table numbers and claims outside the verified rows."""
    request = ReportRequest(
        question=question[:8000 - len(instruction)] + instruction,
        section="matrix",
        snapshot=table,
        context=json.dumps({"evidence": {
            ref: {key: value for key, value in source.items() if key != "table"}
            for ref, source in sources.items()
        }}, ensure_ascii=False),
        execution_note="The comparison table uses source-verified cached measurements.",
    )
    try:
        report = await write_report(request, create_chat_model(max_tokens=4096, timeout=60))
    except ApiProblem as error:
        raise HTTPException(error.status, error.message) from error
    return {"analysis": report.analysis, "table": table, "sources": sources}


async def compare_cached_papers(request: CompareRequest):
    ranked_ids = {paper.id for paper in request.papers}
    if len(ranked_ids) != len(request.papers):
        raise HTTPException(422, "Duplicate paper ID")
    started = perf_counter()
    documents = {}
    source_urls = set()
    cohorts = requested_cohorts(request.question, request.benchmark)
    cohort_sources = {cohort: set() for cohort in cohorts}

    def has_enough_sources():
        if cohorts:
            return (len(cohort_sources[MAPILLARY]) >= 2
                    and (NO_EXTERNAL_DATA not in cohorts or cohort_sources[NO_EXTERNAL_DATA]))
        return len(documents) >= 2

    async def read_batch(papers):
        cached = await asyncio.gather(*(lookup_document(paper.doi, paper.source_url) for paper in papers))
        for paper, source in zip(papers, cached, strict=True):
            if source is None or source.source_url in source_urls:
                continue
            supported = {args[-1] for args, _ in protocol_reads(paper.id, source, cohorts)} if cohorts else set()
            if supported or (not cohorts and next(benchmark_read_options(paper.id, source, request.benchmark), None)):
                documents[paper.id] = source
                source_urls.add(source.source_url)
                for cohort in supported:
                    cohort_sources[cohort].add(paper.id)

    await read_batch(request.papers)
    if not has_enough_sources():
        verified = list({paper.id: paper for paper in request.verified_papers if paper.id not in ranked_ids}.values())
        for offset in range(0, len(verified), 10):
            await read_batch(verified[offset:offset + 10])
            if has_enough_sources():
                break
    if not has_enough_sources():
        raise HTTPException(422, "The selected benchmark needs cached evidence from at least two M3 papers")
    question = f"Compare only the selected benchmark {request.benchmark}. {request.question}"
    try:
        rows, _program = await compare_tables(question, documents, benchmark=request.benchmark)
    except ValueError as error:
        raise HTTPException(422, "Code Mode could not read compatible cached results") from error
    except APIConnectionError as error:
        raise HTTPException(502, "Code Mode could not connect to the model gateway") from error
    rows = [row for row in rows if row.benchmark.casefold() == request.benchmark.casefold()]
    payload = score_payload(rows, documents)
    payload["verified_papers_used"] = list(dict.fromkeys(row.paper for row in rows if row.paper not in ranked_ids))
    if len({row.paper for row in rows}) < 2 or len(rows) != len(payload["evidence"]):
        raise HTTPException(422, "The selected benchmark lacks comparable cached evidence")
    commentary_started = perf_counter()
    payload["report"] = await write_commentary(request.question, payload)
    payload["timings_ms"] = {
        "comparison": round((commentary_started - started) * 1000, 1),
        "commentary": round((perf_counter() - commentary_started) * 1000, 1),
    }
    return payload
