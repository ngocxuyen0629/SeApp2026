"""Experimental Clef triage with generated conditions and actual OpenAlex candidates."""
import asyncio
import json
import re
from time import perf_counter

import httpx

from app.core.config import settings
from app.core.llm.factory import create_chat_model
from app.core.paper_identity import normalize_doi, title_key
from app.directions.schemas import GapInput, VerifyGapRequest
from app.directions.service import VerificationEngine, VerificationError, _schema, _tool_call
from app.papers.openalex_client import OpenAlexClient
from evals.m6_clef_triage import READ_PDF, REFUTE, SKIP, SUPPORT, evaluate_clef_case, next_action


async def extract_scope(model_factory, gap):
    schema = _schema({
        "topic_anchor": {"type": "string"},
        "conditions": {"type": "array", "items": {"type": "string"}},
        "decisive_detail": {"type": "string"},
    }, ["topic_anchor", "conditions", "decisive_detail"])
    raw = await _tool_call(
        model_factory, "extract_abstract_triage_scope", schema,
        f"Gap claim:\n{gap}\n\n"
        "Write a broad topic anchor to identify potentially relevant studies. Separately list only the "
        "explicit study scope conditions (dataset, task, method or evaluation setting), one per item, "
        "at most five. Do not embed the decisive result in the topic anchor or require a named paper "
        "when there is no named paper in the claim. Finally state the single decisive detail the abstract "
        "would need to establish to support or refute the claim. For an absence claim describe the concrete "
        "evidence of an existing counterexample; absence of a mention is not a counterexample. Do not "
        "answer the gap, name additional papers, or add conditions absent from the gap.",
    )
    topic, detail = raw["topic_anchor"].strip(), raw["decisive_detail"].strip()
    conditions = [condition.strip() for condition in raw["conditions"] if condition.strip()]
    if not topic or not detail or len(conditions) > 5:
        raise VerificationError(502, "M6_INVALID_OUTPUT", "Invalid abstract triage scope")
    return {"scope": list(dict.fromkeys([topic, *conditions])), "decisive_detail": detail}


async def extract_named_paper(model_factory, gap):
    schema = _schema({
        "reference": {"type": ["string", "null"]},
        "conditions": {"type": "array", "items": {"type": "string"}},
        "decisive_detail": {"type": "string"},
    }, ["reference", "conditions", "decisive_detail"])
    raw = await _tool_call(
        model_factory, "extract_named_paper_scope", schema,
        f"Gap claim:\n{gap}\n\n"
        "Return a reference only when the claim is about a specific named paper. Copy its literal title, "
        "DOI, or short name exactly from the gap; otherwise return null. A model, method, or topic "
        "mention in a general prior-work claim is not a named paper. For a named paper, list at most five "
        "explicit evaluation or dataset conditions, without the paper identity or disputed detail. "
        "Separately state the decisive detail that would answer the claim; missing information is not evidence."
    )
    reference = (raw["reference"] or "").strip()
    if not reference or not re.search(rf"(?<![\w-]){re.escape(reference)}(?![\w-])", gap, re.IGNORECASE):
        return None
    scope = [condition.strip() for condition in raw["conditions"] if condition.strip()]
    detail = raw["decisive_detail"].strip()
    if not detail or len(scope) > 5:
        raise VerificationError(502, "M6_INVALID_OUTPUT", "Invalid named paper scope")
    return {"reference": reference, "scope": list(dict.fromkeys(scope)), "decisive_detail": detail}


def matching_papers(reference, papers):
    doi = normalize_doi(reference)
    if re.fullmatch(r"10\.\d{4,9}/[^\s?#]+", doi):
        return [paper for paper in papers if normalize_doi(paper["doi"]) == doi]
    key = title_key(reference)
    if not key:
        return []
    exact = [paper for paper in papers if title_key(paper["title"]) == key]
    if exact or not re.fullmatch(r"[\w-]{4,}", reference):
        return exact
    # The short name must stand alone before the subtitle, not merely appear in a derivative paper's title.
    return [paper for paper in papers if title_key(paper["title"].split(":", 1)[0]) == key]


async def evaluate_named_case(client, case, papers, named, model):
    matched = matching_papers(named["reference"], papers)
    rows = [{"title": p["title"], "paper_id": p["paper_id"], "route": SKIP} for p in papers]
    status = "matched" if len(matched) == 1 else "ambiguous" if matched else "not_found"
    seconds = 0
    if status == "matched":
        picked = await evaluate_clef_case(client, {**case, **named, "papers": matched, "identity_verified": True},
                                         {}, model)
        paper = picked["papers"][0]
        rows = [paper if row["paper_id"] == paper["paper_id"] else row for row in rows]
        seconds = picked["seconds"]
    action, candidates = next_action(rows)
    return {"id": case["id"], "papers": rows, "next": action, "pdf_candidates": candidates, "seconds": seconds,
            "identity": {"reference": named["reference"], "status": status,
                         "paper_ids": [paper["paper_id"] for paper in matched]}}


async def capture_case(engine, case):
    req = VerifyGapRequest(gap=GapInput(title=case["gap"], description=""), max_queries=3, max_papers=8)
    start = perf_counter()
    plan, scope = await asyncio.gather(engine.plan({"req": req}), extract_scope(engine.model_factory, case["gap"]))
    result = await engine.search({"req": req, **plan})
    papers = [
        {"paper_id": paper.external_id or key, "title": paper.title or "", "abstract": paper.abstract_text or "",
         "doi": paper.doi, "url": paper.source_url}
        for key, _, paper in result["matches"]
    ]
    return {
        **case, **scope, "papers": papers,
        "queries": [query.model_dump() for query in plan["round_queries"]],
        "search_limitations": result["limitations"],
        "preparation_seconds": round(perf_counter() - start, 3),
    }


def score_review(results, review):
    scores = {}
    for result in results:
        if "error" in result:
            continue
        model = result["model"]
        metrics = scores.setdefault(model, {"reviewed": 0, "correct": 0, "ungraded": 0, "missed_pdf": [],
                                            "extra_pdf": [], "wrong_decisive": [], "next_correct": 0, "next_total": 0})
        if result.get("no_abstracts"):
            continue
        expected = review[result["id"]]
        if set(expected["papers"]) != {paper["paper_id"] for paper in result["papers"]}:
            raise ValueError(f"Reviewed paper IDs differ for {result['id']}.")
        for paper in result["papers"]:
            gold = expected["papers"][paper["paper_id"]]
            route = paper["route"]
            if gold is None:
                metrics["ungraded"] += 1
                continue
            if gold not in (READ_PDF, REFUTE, SUPPORT, SKIP):
                raise ValueError(f"Unknown reviewed route for {paper['paper_id']}.")
            name = {"case": result["id"], "title": paper["title"], "expected": gold, "actual": route}
            metrics["reviewed"] += 1
            metrics["correct"] += gold == route
            if gold == READ_PDF and route != READ_PDF:
                metrics["missed_pdf"].append(name)
            if gold != READ_PDF and route == READ_PDF:
                metrics["extra_pdf"].append(name)
            if route in (SUPPORT, REFUTE) and route != gold:
                metrics["wrong_decisive"].append(name)
        if expected.get("next") is not None:
            metrics["next_total"] += 1
            metrics["next_correct"] += expected["next"] == result["next"]
    return scores


async def run_live_clef(cases, snapshot_path, prepare_only=False, named_paper_first=False):
    if not prepare_only and not (settings.cloudflare_account_id and settings.cloudflare_api_token):
        raise ValueError("Configure Cloudflare credentials for the live Clef trial.")
    async with httpx.AsyncClient(timeout=40) as client:
        def model_factory(**kwargs):
            return create_chat_model(**kwargs, http_async_client=client)

        if snapshot_path.exists():
            snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))
            if [(c["id"], c["gap"]) for c in snapshot["cases"]] != [(c["id"], c["gap"]) for c in cases]:
                raise ValueError("Snapshot case IDs or gap text differ; use a new snapshot path.")
        else:
            engine = VerificationEngine(model_factory, OpenAlexClient(timeout=15))
            captured = []
            for case in cases:
                try:
                    captured.append(await capture_case(engine, case))
                except (VerificationError, httpx.HTTPError) as error:
                    captured.append({**case, "error": getattr(error, "code", type(error).__name__)})
                print(f"{case['id']}: {captured[-1].get('error', 'captured')}", flush=True)
            snapshot = {"generator": settings.llm_model, "cases": captured}
            snapshot_path.parent.mkdir(parents=True, exist_ok=True)
            snapshot_path.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

        errors = [case["id"] for case in snapshot["cases"] if "error" in case]
        if prepare_only:
            return {"summary": {"errors": errors, "captured": len(cases) - len(errors)}, "cases": snapshot["cases"]}
        results = []
        for case in snapshot["cases"]:
            if "error" in case:
                continue
            with_abstract = [p for p in case["papers"] if p["abstract"].strip()]
            named = None
            identity_seconds = 0
            if named_paper_first and with_abstract:
                start = perf_counter()
                try:
                    named = await extract_named_paper(model_factory, case["gap"])
                except VerificationError as error:
                    errors.append(f"{case['id']} identity extraction")
                    results.extend({"id": case["id"], "model": model, "error": error.code}
                                   for model in ("clef-flash", "clef"))
                    continue
                identity_seconds = round(perf_counter() - start, 3)
            for model in ("clef-flash", "clef"):
                if not with_abstract:
                    results.append({"id": case["id"], "model": model, "papers": [], "next": "SEARCH_AGAIN",
                                    "pdf_candidates": [], "no_abstracts": True})
                    continue
                try:
                    if named is None:
                        picked = await evaluate_clef_case(client, {**case, "papers": with_abstract}, {}, model)
                    else:
                        picked = await evaluate_named_case(client, case, with_abstract, named, model)
                except (httpx.HTTPError, KeyError, ValueError) as error:
                    errors.append(f"{case['id']} {model}")
                    picked = {"id": case["id"], "error": type(error).__name__}
                results.append({"model": model, "identity_seconds": identity_seconds, **picked})
    return {"snapshot": str(snapshot_path), "generator": snapshot["generator"],
            "named_paper_first": named_paper_first, "summary": {"errors": errors, "cases": len(cases)},
            "results": results}
