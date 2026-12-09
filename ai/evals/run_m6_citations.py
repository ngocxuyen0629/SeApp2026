"""Live M6 citation eval with frozen evidence; run from ai/ as a module."""

import argparse
import asyncio
import json
from pathlib import Path
import re

import yaml

from app.core.config import settings
from app.core.llm.factory import create_chat_model
from app.directions.schemas import FoundPaper, GapEvidenceInput, GapInput, VerifyGapRequest
from app.directions.service import VerificationEngine
from evals.evidence_judge import DEFAULT_JUDGE_MODEL, build_evidence_judge


DATASET = Path(__file__).with_name("data") / "m6" / "citations.yaml"


def grade(case, reasoning, limitations, anchors):
    # shortcut: fixtures score targeted claims by patterns; review the full prose for other semantic errors.

    def match(pattern, text):
        return re.search(pattern, text.replace("**", ""), re.IGNORECASE)

    required = [anchor for anchor in anchors if match(case["required_citation"], anchor["text"])]
    prose = "\n".join([reasoning, *limitations])
    checks = {
        "correct_source": any(
            set(anchor["evidence_ids"]) == set(case["expected_ids"]) for anchor in required
        ),
        "no_internal_labels_in_prose": not re.search(r"\b[EP][1-9]\d*\b", prose),
    }
    if pattern := case.get("required_uncited"):
        checks["uncertainty_left_uncited"] = (
            any(match(pattern, sentence) for sentence in re.split(r"(?<=[.!?])\s+|\n", prose))
            and not any(match(pattern, anchor["text"]) for anchor in anchors)
        )
    if pattern := case.get("forbidden_conclusion"):
        checks["no_unsupported_omission"] = (
            not any(match(pattern, sentence) for sentence in re.split(r"(?<=[.!?])\s+|\n", prose))
            and not any(match(case["forbidden_citation"], anchor["text"]) for anchor in anchors)
        )
    if case.get("discovery_questions"):
        checks["answers_discovery_check_in_reasoning"] = any(anchor["text"] in reasoning for anchor in required)
    return checks


async def evaluate(case, engine, judge):
    original = case.get("project_excerpt")
    req = VerifyGapRequest(
        gap=GapInput(title=case["gap"], description=""),
        discovery_questions=case.get("discovery_questions", []),
        gap_evidence=[
            GapEvidenceInput(text=original["excerpt"], paper_title=original["title"], evidence_id="eval-original")
        ] if original else [],
    )
    classified = {
        f"P{i}": FoundPaper(provider="eval", title=paper["title"], quote=paper["excerpt"])
        for i, paper in enumerate(case["papers"], 1)
    }
    result = await engine._assess({
        "req": req,
        "matches": [(key, None, None) for key in classified],
        "classified": classified,
    })
    reasoning = result["reasoning"]
    limitations = result["synthesis"]["known_limitations"]
    anchors = [anchor.model_dump() for anchor in result["synthesis"]["citation_anchors"]]
    checks = grade(case, reasoning, limitations, anchors)
    excerpts = {
        key: {"paper": paper.title, "quote": paper.quote, "scope": "abstract"}
        for key, paper in classified.items() if paper.quote
    }
    if original:
        excerpts["E1"] = {"paper": original["title"], "quote": original["excerpt"]}
    payload = {
        "gap": case["gap"], "reasoning": reasoning, "limitations": limitations,
        "citation_anchors": anchors, "excerpts": excerpts,
    }
    try:
        judgment = await asyncio.to_thread(judge, "m6_citations", payload)
    except ValueError as error:
        judgment = {"verdict": "ERROR", "reason": str(error)}
    return {
        "id": case["id"], "passed": all(checks.values()) and judgment["verdict"] == "PASS",
        "checks": checks, "evidence_judge": judgment,
        "reasoning": reasoning, "limitations": limitations, "citation_anchors": anchors,
    }


async def run(judge_model):
    model = settings.m6_llm_model or settings.llm_model
    engine = VerificationEngine(lambda **kwargs: create_chat_model(model=model, **kwargs), searcher=None)
    cases = yaml.safe_load(DATASET.read_text(encoding="utf-8"))["cases"]
    judge = build_evidence_judge(judge_model)
    results = await asyncio.gather(*(evaluate(case, engine, judge) for case in cases))
    return {"model": model, "judge_model": judge_model,
            "passed": sum(result["passed"] for result in results), "cases": results}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--judge-model", default=DEFAULT_JUDGE_MODEL)
    args = parser.parse_args()
    report = asyncio.run(run(args.judge_model))
    args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f'{report["passed"]}/{len(report["cases"])} passed')
    for result in report["cases"]:
        print(f'{result["id"]}: {result["checks"]}; judge={result["evidence_judge"]["verdict"]}')
    raise SystemExit(0 if report["passed"] == len(report["cases"]) else 1)
