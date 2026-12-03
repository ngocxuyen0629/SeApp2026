"""Score M3 precision against an evidence-reviewed benchmark pool."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path

from app.papers.benchmark_rank import title_key


HERE = Path(__file__).resolve().parent
DEFAULT_POOL = HERE / "data" / "m3-cifar10-pool.json"
JUDGMENTS = ("relevant", "nonrelevant", "uncertain")
SLOT_LABELS = (*JUDGMENTS, "unjudged", "duplicate", "empty")


def index_judgments(judgments):
    index = {}
    for paper in judgments:
        if paper["label"] not in JUDGMENTS:
            raise ValueError(f"Unknown judgment label for {paper['title']}")
        for title in (paper["title"], *paper.get("aliases", [])):
            key = title_key(title)
            if not key or (key in index and index[key] is not paper):
                raise ValueError(f"Invalid or conflicting paper title: {title}")
            index[key] = paper
    return index


def score_ranking(titles, pool, *, k=20):
    """Use fixed rank slots and give bounds for papers with unresolved relevance."""
    if k <= 0:
        raise ValueError("Rank cutoff must be positive")
    index = index_judgments(pool["judgments"])
    counts = dict.fromkeys(SLOT_LABELS, 0)
    seen = set()
    slots = []
    for rank, title in enumerate(titles[:k], 1):
        key = title_key(title)
        paper = index.get(key)
        canonical = paper["title"] if paper else title
        ident = title_key(canonical)
        if not ident:
            label = "empty"
        elif ident in seen:
            label = "duplicate"
        else:
            seen.add(ident)
            label = paper["label"] if paper else "unjudged"
        counts[label] += 1
        slots.append({"rank": rank, "title": title, "canonical_title": canonical, "label": label})
    counts["empty"] += max(0, k - len(slots))
    return {
        "k": k,
        "counts": counts,
        "precision_lower_bound": counts["relevant"] / k,
        "precision_upper_bound": (counts["relevant"] + counts["uncertain"] + counts["unjudged"]) / k,
        "judgment_coverage": sum(counts[label] for label in JUDGMENTS) / k,
        "slots": slots,
    }


def ranked_titles(raw):
    payload = raw.get("response", raw)
    titles = {paper["externalId"]: paper["title"] for paper in payload["candidates"]
              if paper.get("externalId") and paper.get("title")}
    return [titles[paper_id] for paper_id in payload["ranked"]]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pool", type=Path, default=DEFAULT_POOL)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--response", type=Path, help="Saved M3 benchmark-search response")
    source.add_argument("--ranking", type=Path, help="JSON array of paper titles in returned order")
    args = parser.parse_args()
    pool = json.loads(args.pool.read_text(encoding="utf-8-sig"))
    try:
        raw = json.loads((args.response or args.ranking).read_text(encoding="utf-8-sig"))
        titles = ranked_titles(raw) if args.response else raw
        if not isinstance(titles, list) or any(not isinstance(title, str) for title in titles):
            raise ValueError("Expected a list of paper titles")
    except (KeyError, TypeError, ValueError) as exc:
        parser.error(f"Invalid ranked result: {exc}")
    k = pool["cutoff"]
    metrics = score_ranking(titles, pool, k=k)
    report = {
        "pool_id": pool["pool_id"], "benchmark": pool["benchmark"],
        "pool_size": len(pool["judgments"]), **metrics,
    }
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    path = HERE / "results" / f"m3-pool-{stamp}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(path)
    counts = metrics["counts"]
    print(f"P@{k} {metrics['precision_lower_bound']:.1%}–{metrics['precision_upper_bound']:.1%} "
          f"relevant {counts['relevant']}/{k}, nonrelevant {counts['nonrelevant']}, "
          f"uncertain {counts['uncertain']}, unjudged {counts['unjudged']}")


if __name__ == "__main__":
    main()
