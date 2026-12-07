"""Loopback-only eval entry point for comparing M4's table workflows."""

import asyncio
from contextlib import asynccontextmanager
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter

from fastapi import Depends, FastAPI, HTTPException, Request
from openai import APIConnectionError
from pydantic import BaseModel, Field, TypeAdapter

from app.analysis.code_mode import Observation, compare_tables
from app.analysis.comparison import score_payload as _score_payload, write_commentary as _write_commentary
from app.analysis.schemas import AnalyzeRequest
from app.analysis.workflow import analyze_paper
from app.core.config import settings
from app.core.errors import ApiProblem
from app.core.fulltext_cache import lookup_document, store_document
from app.core.llm.factory import create_chat_model
from app.core.llm.structured import json_object_from_text
from app.analysis.comparison_commentary import ReportRequest, write_report

@asynccontextmanager
async def _lifespan(app: FastAPI):
    app.state.code_mode_slots = asyncio.Semaphore(10)
    yield


async def _limit_code_mode(mode: str, request: Request):
    if mode == "code-mode":
        async with request.app.state.code_mode_slots:
            yield
    else:
        yield


app = FastAPI(lifespan=_lifespan)
_rows = TypeAdapter(list[Observation])


class TableFixture(BaseModel):
    caption: str
    scope: str
    page: int | None = None
    rows: list[list[str]] = Field(min_length=2, max_length=100)


class PaperFixture(BaseModel):
    id: str
    title: str
    source_url: str
    doi: str | None = None
    text: str = Field(default="", max_length=150_000)
    tables: list[TableFixture] = Field(min_length=1, max_length=12)


class CompareFixture(BaseModel):
    question: str = Field(max_length=4000)
    papers: list[PaperFixture] = Field(min_length=2, max_length=10)


async def _baseline(request):
    analyses = await asyncio.gather(*(analyze_paper(AnalyzeRequest(
        title=paper.title, doi=paper.doi, source_url=paper.source_url, allow_full_text=True, scope="FULL_TEXT",
    )) for paper in request.papers))
    snapshot = [{
        "paper": paper.id, "title": paper.title, "analysis": analysis.model_dump(),
        "tables": [{"table": i, "caption": table.caption, "scope": table.scope, "columns": table.rows[0]}
                   for i, table in enumerate(paper.tables, 1)],
    } for paper, analysis in zip(request.papers, analyses)]
    question = request.question + """
Return a JSON object with a rows array as the analysis text, with no prose. Each row contains paper (input ID),
table (one-based table number in that paper), model, benchmark, metric, split (validation or test), protocol,
unit (% or number), numeric score, rank (1-based within the group), quote (verbatim complete pipe-separated
table row, without outer pipes). Match benchmark, metric, split, protocol, and unit exactly. Keep groups in
lexicographic order by those keys. Within a group rank WER and CER ascending and the other metrics descending.
Use the scope labels verbatim (without 'Benchmark:' and 'Protocol:'). Include only author-owned results and
omit the suffix '(Ours)' from model. Use the table index from the catalog and the quote from the analysis.
If unavailable omit the row."""
    try:
        report = await write_report(ReportRequest(question=question, section="matrix",
                                                  snapshot=json.dumps(snapshot, ensure_ascii=False),
                                                  execution_note="Compared cached paper analyses."),
                                    create_chat_model(max_tokens=4096, timeout=60))
    except ApiProblem as error:
        raise HTTPException(error.status, error.message) from error
    result = json_object_from_text(report.analysis) or {}
    if "rows" not in result:
        raise HTTPException(502, "Baseline report did not return structured rows")
    return _rows.validate_python(result["rows"])


@app.post("/compare/{mode}", dependencies=[Depends(_limit_code_mode)])
async def compare(mode: str, request: CompareFixture, include_report: bool = False):
    if mode not in {"baseline", "code-mode"}:
        raise HTTPException(404)
    if len({paper.id for paper in request.papers}) != len(request.papers):
        raise HTTPException(422, "Duplicate paper ID")
    documents = {}
    for paper in request.papers:
        await store_document(paper.source_url, paper.text, [table.model_dump() for table in paper.tables],
                             source_kind="fixture", doi=paper.doi)
        document = await lookup_document(paper.doi, paper.source_url)
        if document is None:
            raise HTTPException(500, "The replay document could not be stored in the M3 cache")
        documents[paper.id] = document
    comparison_start = perf_counter()
    if mode == "baseline":
        payload = _score_payload(await _baseline(request), documents)
    else:
        try:
            rows, program = await compare_tables(request.question, documents)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        except APIConnectionError as error:
            raise HTTPException(502, "Code Mode could not connect to the model gateway") from error
        payload = {**_score_payload(rows, documents), "program": program}
    if include_report and payload["rows"] and len(payload["rows"]) == len(payload["evidence"]):
        commentary_start = perf_counter()
        payload["report"] = await _write_commentary(request.question, payload)
        payload["timings_ms"] = {
            "comparison": round((commentary_start - comparison_start) * 1000, 1),
            "commentary": round((perf_counter() - commentary_start) * 1000, 1),
        }
    return payload


if __name__ == "__main__":
    import argparse
    import uvicorn

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18129)
    args = parser.parse_args()
    with TemporaryDirectory(prefix="seapp-m4-code-mode-") as directory:
        settings.fulltext_cache_path = Path(directory) / "fulltext.sqlite"
        uvicorn.run(app, host="127.0.0.1", port=args.port)
