import json

from evals.run_m3_pool import DEFAULT_POOL, ranked_titles, score_ranking


def test_pool_scores_preserve_rank_slots_and_separate_uncertain_from_unjudged():
    pool = {"judgments": [
        {"title": "Published Paper", "aliases": ["Published preprint"], "label": "relevant"},
        {"title": "Different split", "label": "nonrelevant"},
        {"title": "Missing protocol", "label": "uncertain"},
    ]}
    result = score_ranking(
        ["published preprint.", "Published Paper", "Different split", "Missing protocol", "New paper"],
        pool,
        k=6,
    )
    assert result["counts"] == {
        "relevant": 1, "nonrelevant": 1, "uncertain": 1, "unjudged": 1, "duplicate": 1, "empty": 1,
    }
    assert result["precision_lower_bound"] == 1 / 6
    assert result["precision_upper_bound"] == 3 / 6
    assert result["judgment_coverage"] == 3 / 6
    assert "anchor_recall" not in result


def test_saved_m3_response_scores_the_ranked_papers_in_order():
    pool = json.loads(DEFAULT_POOL.read_text(encoding="utf-8"))
    assert len(pool["judgments"]) == 57
    titles_by_label = {row["label"]: row["title"] for row in pool["judgments"]}
    saved = {"response": {
        "candidates": [
            {"externalId": "wrong", "title": titles_by_label["nonrelevant"]},
            {"externalId": "unranked", "title": "Screened only"},
            {"externalId": "right", "title": titles_by_label["relevant"]},
        ],
        "verified": ["wrong", "right"],
        "ranked": ["right", "wrong"],
    }}
    score = score_ranking(ranked_titles(saved), pool, k=2)
    assert [row["label"] for row in score["slots"]] == ["relevant", "nonrelevant"]
    assert score["precision_lower_bound"] == score["precision_upper_bound"] == 0.5
