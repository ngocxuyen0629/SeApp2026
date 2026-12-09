"""Paired live M6 evaluation: the same abstract verdict with and without PDF fallback."""
import argparse
import asyncio
from copy import deepcopy
import html
import json
from pathlib import Path
import re
from statistics import median
from time import perf_counter

import httpx
import yaml

from app.core.config import settings
from app.core.llm.factory import create_chat_model
from app.directions.schemas import FoundPaper, GapInput, VerifyGapRequest
from app.directions.service import VerificationEngine, VerificationError
from app.papers.schemas import PaperMetadata
from evals.evidence_judge import DEFAULT_JUDGE_MODEL, build_evidence_judge, verification_input
from evals.m6_clef_live import run_live_clef, score_review
from evals.m6_clef_triage import REFUTE, SUPPORT, evaluate_clef_case


DATASET = Path(__file__).with_name("data") / "m6" / "validate-pdf.yaml"


class PairedEngine(VerificationEngine):
    """Replay the shared abstract assessment once, then use the real engine for PDF evidence."""

    first_assessment: dict | None = None

    async def _assess(self, state):
        if self.first_assessment is not None:
            result, self.first_assessment = self.first_assessment, None
            return result
        return await super()._assess(state)


async def read_abstract(client, source):
    response = await client.get(source)
    response.raise_for_status()
    block = re.search(r'<blockquote[^>]+abstract[^>]*>(.*?)</blockquote>', response.text, re.S)
    if not block:
        raise ValueError("Public abstract missing")
    return " ".join(html.unescape(re.sub(r"<[^>]*>", " ", block[1])).split()).removeprefix("Abstract: ")


def grade(case, verdict, paper: FoundPaper):
    if verdict == "NEEDS_REVIEW":
        return "correct" if case["expected"] == verdict and paper.pdf_page is None else "unresolved"
    if verdict != case["expected"]:
        return "wrong_verdict"
    if paper.pdf_page is not None and paper.pdf_page not in case.get("pages", []):
        return "unsupported_citation"
    quote = " ".join((paper.quote or "").casefold().split())
    if any(term.casefold() not in quote for term in case.get("quote_terms", [])):
        return "unsupported_citation"
    return "correct"


def assessment(case, result, paper, seconds):
    return {
        "verdict": result["verdict"],
        "grade": grade(case, result["verdict"], paper),
        "reasoning": result["reasoning"],
        "citation_anchors": [anchor.model_dump() for anchor in result.get("synthesis", {}).get("citation_anchors", [])],
        "would_search_again": result["needs_more_search"],
        # This runner supplies publisher PDF URLs without arXiv identifiers.
        "pdf_attempted": result.get("full_text_attempted", False),
        "pdf_page": paper.pdf_page,
        "quote": paper.quote,
        "scope_check": result.get("scope_check"),
        "seconds": round(seconds, 3),
    }


async def evaluate(case, paper, model_factory):
    engine = PairedEngine(model_factory, None)
    req = VerifyGapRequest(gap=GapInput(title=case["gap"], description=""))
    state = {"req": req, "rounds": 1, "matches": [(paper.external_id, None, paper)]}
    start = perf_counter()
    state.update(await engine.classify(state))
    baseline = await engine._assess(state)
    baseline_seconds = perf_counter() - start
    initial = assessment(case, baseline, engine.ordered_papers(state)[0], baseline_seconds)

    engine.first_assessment = deepcopy(baseline)
    trial_state = deepcopy(state)
    start = perf_counter()
    trial = await engine.synthesize(trial_state)
    additional_seconds = perf_counter() - start
    with_pdf = assessment(case, trial, engine.ordered_papers({**trial_state, **trial})[0],
                          baseline_seconds + additional_seconds)
    return {**case, "paper": paper.title, "pdf_url": paper.source_url, "abstract": paper.abstract_text,
            "abstract_only": initial, "with_pdf": with_pdf, "additional_seconds": round(additional_seconds, 3)}


def summarize(cases):
    completed = [case for case in cases if "error" not in case]
    out = {"completed": len(completed), "errors": [case["id"] for case in cases if "error" in case]}
    for arm in ("abstract_only", "with_pdf"):
        out[arm] = {
            grade: sum(case[arm]["grade"] == grade for case in completed)
            for grade in ("correct", "unresolved", "wrong_verdict", "unsupported_citation")
        }
    out["rescued"] = [c["id"] for c in completed if c["abstract_only"]["grade"] != "correct"
                      and c["with_pdf"]["grade"] == "correct"]
    out["regressed"] = [c["id"] for c in completed if c["abstract_only"]["grade"] == "correct"
                        and c["with_pdf"]["grade"] != "correct"]
    out["unnecessary_pdf"] = [c["id"] for c in completed if c["group"] in ("abstract_enough", "scope_mismatch")
                              and c["with_pdf"]["pdf_attempted"]]
    attempted = [c["additional_seconds"] for c in completed if c["with_pdf"]["pdf_attempted"]]
    out["pdf_attempts"] = len(attempted)
    out["median_pdf_seconds"] = round(median(attempted), 3) if attempted else None
    return out


async def run(dataset, cases, judge_model=DEFAULT_JUDGE_MODEL):
    judge = build_evidence_judge(judge_model) if judge_model else None
    model = settings.m6_llm_model or settings.llm_model
    async with httpx.AsyncClient(timeout=45) as client:
        def model_factory(**kwargs):
            return create_chat_model(model=model, **kwargs, http_async_client=client)

        papers = {}
        for key in dict.fromkeys(case["paper"] for case in cases):
            source = dataset["papers"][key]
            abstract = await read_abstract(client, source["abstract_url"])
            papers[key] = PaperMetadata(source_provider="eval", external_id=key, title=source["title"],
                                        source_url=source["pdf_url"], abstract_text=abstract)

        gate = asyncio.Semaphore(2)

        async def run_case(case):
            async with gate:
                paper = papers[case["paper"]]
                if "pdf_url" in case:
                    paper = paper.model_copy(update={"source_url": case["pdf_url"]})
                try:
                    outcome = await evaluate(case, paper, model_factory)
                except VerificationError as error:
                    outcome = {**case, "error": error.code}
                if judge and "error" not in outcome:
                    for arm in ("abstract_only", "with_pdf"):
                        assessment = outcome[arm]
                        payload = verification_input(
                            case["gap"], assessment["verdict"], assessment["reasoning"], [],
                            [{"title": paper.title, "quote": assessment["quote"], "pdfPage": assessment["pdf_page"]}],
                        )
                        try:
                            assessment["evidence_judge"] = await asyncio.to_thread(judge, "m6", payload)
                        except ValueError as error:
                            assessment["evidence_judge"] = {"error": str(error), "model": judge_model}
                print(f"{case['id']}: {outcome.get('error', 'completed')}", flush=True)
                return outcome

        results = await asyncio.gather(*(run_case(case) for case in cases))
    summary = summarize(results)
    if judge:
        summary["evidence_judge"] = {}
        for arm in ("abstract_only", "with_pdf"):
            judgments = [case[arm]["evidence_judge"] for case in results if "error" not in case]
            summary["evidence_judge"][arm] = {
                verdict: sum(item.get("verdict", "ERROR") == verdict for item in judgments)
                for verdict in ("PASS", "FAIL", "UNCLEAR", "ERROR")
            }
    return {"version": dataset["version"], "model": model,
            "judge_model": judge_model, "summary": summary, "cases": results}


async def run_clef(dataset, cases, model):
    if not (settings.cloudflare_account_id and settings.cloudflare_api_token):
        raise ValueError("Configure Cloudflare credentials for the Clef trial.")
    async with httpx.AsyncClient(timeout=30) as client:
        abstracts = {}
        for key in dict.fromkeys(p["source"] for case in cases for p in case["papers"] if "source" in p):
            source = dataset["papers"][key]
            abstracts[key] = source["title"], await read_abstract(client, source["abstract_url"])

        results = []
        for case in cases:
            try:
                results.append(await evaluate_clef_case(client, case, abstracts, model))
            except (httpx.HTTPError, KeyError, ValueError) as error:
                results.append({"id": case["id"], "error": type(error).__name__})
    completed = [case for case in results if "error" not in case]
    papers = [paper for case in completed for paper in case["papers"]]
    summary = {
        "papers_correct": sum(paper["route"] == paper["expected"] for paper in papers),
        "papers_total": len(papers),
        "gap_actions_correct": sum(case["next"] == case["expected_next"] for case in completed),
        "gap_actions_total": len(completed),
        "wrong_decisive": [paper["title"] for paper in papers
                           if paper["route"] in (SUPPORT, REFUTE) and paper["route"] != paper["expected"]],
        "errors": [case["id"] for case in results if "error" in case],
    }
    return {"version": dataset["version"], "model": model, "summary": summary, "cases": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--case", action="append", help="Run only a selected case ID; repeat to select more.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--clef-triage", action="store_true", help="Try four-way abstract triage on groups of papers.")
    mode.add_argument("--clef-live", action="store_true", help="Generate conditions and retrieve actual OpenAlex papers.")
    judge = parser.add_mutually_exclusive_group()
    judge.add_argument("--judge-model", help=f"Paired verification judge (default: {DEFAULT_JUDGE_MODEL}).")
    judge.add_argument("--no-judge", action="store_true", help="Run only the existing code checks.")
    parser.add_argument("--clef-model", choices=("clef-flash", "clef"),
                        help="Run only this model (default: Flash for triage fixtures, both for live).")
    parser.add_argument("--snapshot", type=Path, help="Capture or replay the generated conditions and ranked papers.")
    parser.add_argument("--prepare-only", action="store_true", help="Capture the live shortlist without calling Clef.")
    parser.add_argument("--audit", type=Path, help="Score live routes against a separate, blinded review JSON.")
    parser.add_argument("--named-paper-first", action="store_true", help="Match an explicit paper title or DOI before triage.")
    parser.add_argument("--verify-named", action="store_true", help="Group same-title records and verify the selected evidence.")
    parser.add_argument("--replay-triage", type=Path, help="Use recorded Clef decisions for the identical gap and abstract.")
    args = parser.parse_args()
    if (args.clef_live or args.clef_triage) and (args.judge_model or args.no_judge):
        parser.error("Judge options apply only to paired verification, not to Clef trials")
    if args.clef_live and (not args.snapshot or args.snapshot.resolve() == args.output.resolve()):
        parser.error("--clef-live requires a --snapshot path distinct from --output")
    if not args.clef_live and (args.snapshot or args.prepare_only or args.audit or args.named_paper_first or args.verify_named):
        parser.error("Options for snapshot, capture, review or named-paper matching require --clef-live")
    if args.prepare_only and args.named_paper_first:
        parser.error("--named-paper-first compares triage on captured shortlists")
    if args.verify_named and not args.named_paper_first:
        parser.error("--verify-named requires --named-paper-first")
    if args.replay_triage and (not args.verify_named or args.replay_triage.resolve() == args.output.resolve()):
        parser.error("--replay-triage requires verification and an output path distinct from the replay file")
    if args.audit and (args.prepare_only or args.audit.resolve() == args.output.resolve()):
        parser.error("--audit requires a Clef run and an output path distinct from the audit file")
    dataset = yaml.safe_load(DATASET.read_text(encoding="utf-8"))
    dataset_key = "cases"
    if args.clef_live:
        dataset_key = "clef_live_cases"
    elif args.clef_triage:
        dataset_key = "clef_cases"
    dataset_cases = dataset[dataset_key]
    if args.clef_live:
        dataset_cases = [*dataset_cases, *dataset["clef_identity_holdout"]]
    cases = [case for case in dataset_cases if not args.case or case["id"] in args.case]
    if not cases or args.case and set(args.case) != {case["id"] for case in cases}:
        parser.error("Use a known case ID")
    if args.clef_live:
        replay = json.loads(args.replay_triage.read_text(encoding="utf-8")) if args.replay_triage else None
        models = (args.clef_model,) if args.clef_model else ("clef-flash", "clef")
        report = asyncio.run(run_live_clef(cases, args.snapshot, args.prepare_only, args.named_paper_first,
                                          args.verify_named, replay, models))
        if args.audit:
            report["summary"]["review"] = score_review(report["results"], json.loads(args.audit.read_text(encoding="utf-8")))
    else:
        report = asyncio.run(run_clef(dataset, cases, args.clef_model or "clef-flash")
                             if args.clef_triage else run(dataset, cases, None if args.no_judge else
                                                           args.judge_model or DEFAULT_JUDGE_MODEL))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report["summary"], indent=2))
    judge_errors = sum(arm["ERROR"] for arm in report["summary"].get("evidence_judge", {}).values())
    return int(bool(report["summary"]["errors"] or judge_errors))


if __name__ == "__main__":
    raise SystemExit(main())
