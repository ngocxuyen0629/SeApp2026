"""Compare M6 paper/query budgets on the same OpenAlex results, without running the LLM."""
import argparse
import asyncio
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from statistics import mean

import yaml

from app.directions.schemas import GapInput, QueryItem, VerifyGapRequest
from app.directions.service import VerificationEngine, _key
from app.papers.openalex_client import OpenAlexClient
from app.papers.schemas import PaperMetadata


DATASET = Path(__file__).with_name("data") / "m6" / "validation-search.yaml"
PAPER_BUDGETS = (4, 6, 8, 10, 12, 16)
QUERY_BUDGETS = (1, 2, 3)


class SearchReplay:
    def __init__(self, batches):
        self.batches = {
            query: [PaperMetadata.model_validate(paper) for paper in papers]
            for query, papers in batches.items()
        }

    async def search(self, query, per_page):
        return self.batches[query][:per_page]


def select_legacy(searcher, queries, selected, limit):
    """The prior query-order policy filled the whole budget on the first round."""
    papers = {_key(paper): paper for paper in selected}
    for query in queries:
        for paper in searcher.batches[query]:
            if len(papers) >= limit:
                return list(papers.values())
            if key := _key(paper):
                papers.setdefault(key, paper)
    return list(papers.values())


def title_key(title):
    return re.sub(r"[\W_]+", " ", (title or "").casefold()).strip()


def score(papers, targets):
    matches = []
    for target in targets:
        arxiv_doi = "10.48550/arxiv." + target["url"].rsplit("/", 1)[-1].lower()
        target_titles = {title_key(title) for title in [target["title"], *target.get("alternate_titles", [])]}
        hits = [(rank, paper) for rank, paper in enumerate(papers, 1)
                if title_key(paper.title) in target_titles or (paper.doi or "").lower() == arxiv_doi]
        if hits:
            matches.append({"title": target["title"], "rank": hits[0][0],
                            "has_abstract": any(paper.abstract_text for _, paper in hits)})
    return {
        "papers": [paper.title for paper in papers],
        "matches": matches,
        "recall": len(matches) / len(targets),
        "reciprocal_rank": 1 / min((match["rank"] for match in matches), default=float("inf")),
    }


async def evaluate_case(case, searcher, strategy, max_queries, max_papers):
    first_queries = case["first"][:max_queries]
    follow_up_queries = case["follow_up"][:max_queries]
    if strategy == "legacy":
        first = select_legacy(searcher, first_queries, [], max_papers)
        final = select_legacy(searcher, follow_up_queries, first, max_papers)
    else:
        engine = VerificationEngine(None, searcher)
        req = VerifyGapRequest(gap=GapInput(title=case["gap"], description=""),
                               max_queries=max_queries, max_papers=max_papers)
        state = await engine.search({"req": req, "rounds": 1,
                                     "round_queries": [QueryItem(query=q) for q in first_queries]})
        first = [match[2] for match in state["matches"]]
        state = await engine.search({**state, "req": req, "rounds": 2,
                                     "round_queries": [QueryItem(query=q) for q in follow_up_queries]})
        final = [match[2] for match in state["matches"]]
    return {
        "id": case["id"],
        "target_count": len(case["targets"]),
        "first": score(first, case["targets"]),
        "with_follow_up": score(final, case["targets"]),
    }


def summarize(cases, phase):
    scores = [case[phase] for case in cases]
    return {
        "cases_with_hit": sum(bool(item["matches"]) for item in scores),
        "cases_with_abstract_hit": sum(any(match["has_abstract"] for match in item["matches"]) for item in scores),
        "targets_found": sum(len(item["matches"]) for item in scores),
        "target_count": sum(case["target_count"] for case in cases),
        "mean_recall": round(mean(item["recall"] for item in scores), 3),
        "mrr": round(mean(item["reciprocal_rank"] for item in scores), 3),
        "mean_papers": round(mean(len(item["papers"]) for item in scores), 2),
    }


async def run(snapshot_path):
    dataset = yaml.safe_load(DATASET.read_text(encoding="utf-8"))
    cases = dataset["cases"]
    queries = list(dict.fromkeys(query for case in cases for phase in ("first", "follow_up") for query in case[phase]))
    if snapshot_path.is_file():
        snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))
        if snapshot["version"] != dataset["version"] or set(snapshot["batches"]) != set(queries):
            raise ValueError("Snapshot differs from the suite version or queries; use a new snapshot path.")
    else:
        client = OpenAlexClient()
        batches = {}
        for query in queries:
            batches[query] = [paper.model_dump(mode="json") for paper in await client.search(query, per_page=6)]
        snapshot = {"version": dataset["version"], "captured_at": datetime.now(timezone.utc).isoformat(),
                    "batches": batches}
        snapshot_path.parent.mkdir(parents=True, exist_ok=True)
        snapshot_path.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")

    searcher = SearchReplay(snapshot["batches"])
    pool = {}
    for case in cases:
        candidates = [paper for query in case["first"] + case["follow_up"] for paper in searcher.batches[query]]
        pool[case["id"]] = [match["title"] for match in score(candidates, case["targets"])["matches"]]
    strategies = [("legacy", 3, 8)] + [
        ("round_robin", queries, papers) for queries in QUERY_BUDGETS for papers in PAPER_BUDGETS
    ]
    configurations = []
    for strategy, max_queries, max_papers in strategies:
        results = [await evaluate_case(case, searcher, strategy, max_queries, max_papers) for case in cases]
        configurations.append({
            "strategy": strategy, "max_queries": max_queries, "max_papers": max_papers,
            "first": summarize(results, "first"), "with_follow_up": summarize(results, "with_follow_up"),
            "cases": results,
        })
    return {"version": dataset["version"], "captured_at": snapshot["captured_at"], "cases": len(cases),
            "candidate_pool": pool, "configurations": configurations}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, required=True,
                        help="Save live OpenAlex results here, or replay if the file exists.")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.resolve() == args.snapshot.resolve():
        parser.error("--output must differ from --snapshot")
    report = asyncio.run(run(args.snapshot))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{report['cases']} cases, {len(report['configurations'])} configurations: {args.output}")


if __name__ == "__main__":
    main()
