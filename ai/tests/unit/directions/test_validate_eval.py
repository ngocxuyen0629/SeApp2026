import asyncio

import pytest

from app.directions.schemas import FoundPaper
from app.directions.service import VerificationEngine
from app.papers.schemas import PaperMetadata
from evals.m6_clef_live import evaluate_named_case, matching_papers, replay_paper, score_review
from evals.m6_clef_triage import READ_PDF, REFUTE, SKIP, SUPPORT, next_action, paper_route
from evals.m6_named_verification import published_version
from evals.run_m6_validate import evaluate, grade, summarize


def test_validate_eval_requires_expected_verdict_page_and_evidence():
    case = {"expected": "CONTRADICTED", "pages": [6], "quote_terms": ["AdamW", "Cityscapes"]}
    paper = FoundPaper(provider="eval", title="SegFormer",
                       quote="Trained with AdamW\non Cityscapes.", pdf_page=6)

    assert grade(case, "CONTRADICTED", paper) == "correct"
    assert grade(case, "NEEDS_REVIEW", paper.model_copy(update={"pdf_page": None})) == "unresolved"
    assert grade(case, "EVIDENCE_SUPPORTED", paper) == "wrong_verdict"
    assert grade(case, "CONTRADICTED", paper.model_copy(update={"pdf_page": 9})) == "unsupported_citation"
    assert grade(case, "CONTRADICTED", paper.model_copy(update={"quote": "We use AdamW."})) == "unsupported_citation"


def test_validate_eval_counts_rescues_and_separates_pdf_cost_on_controls():
    cases = [
        {"id": "rescued", "group": "pdf_needed", "additional_seconds": 12,
         "abstract_only": {"grade": "unresolved"}, "with_pdf": {"grade": "correct", "pdf_attempted": True}},
        {"id": "control", "group": "abstract_enough", "additional_seconds": 2,
         "abstract_only": {"grade": "correct"}, "with_pdf": {"grade": "correct", "pdf_attempted": True}},
        {"id": "failed", "error": "M6_PROVIDER_UNAVAILABLE"},
    ]
    report = summarize(cases)

    assert report["rescued"] == ["rescued"]
    assert report["unnecessary_pdf"] == ["control"]
    assert report["errors"] == ["failed"]
    assert report["median_pdf_seconds"] == 7


def test_validate_eval_reuses_the_exact_abstract_assessment(monkeypatch):
    calls = []
    paper = PaperMetadata(source_provider="eval", external_id="P1", title="Paper")

    async def classify(_engine, _state):
        return {"classified": {"P1": FoundPaper(provider="eval", title="Paper", quote="A direct counterexample.")}}

    async def assess(_engine, _state):
        calls.append(True)
        return {"verdict": "CONTRADICTED", "insufficient": False,
                "reasoning": "A direct counterexample", "needs_more_search": False}

    monkeypatch.setattr(VerificationEngine, "classify", classify)
    monkeypatch.setattr(VerificationEngine, "_assess", assess)
    case = {"id": "control", "group": "abstract_enough", "expected": "CONTRADICTED", "gap": "Claim"}
    result = asyncio.run(evaluate(case, paper, None))

    assert len(calls) == 1
    assert result["abstract_only"]["grade"] == result["with_pdf"]["grade"] == "correct"
    assert not result["with_pdf"]["pdf_attempted"]


def test_clef_paper_route_requires_evidence_for_the_paper_in_scope():
    refute = {"label": REFUTE, "quote": "A counterexample."}
    detail = {"label": "MATCH", "quote": "Reports p95."}
    assert paper_route([{"label": "UNKNOWN"}], detail, refute) == SKIP
    assert paper_route([{"label": "MATCH"}, {"label": "MISMATCH"}], detail, refute) == SKIP
    assert paper_route([{"label": "MATCH"}, {"label": "UNKNOWN"}], detail, refute) == READ_PDF
    assert paper_route([{"label": "MATCH"}], {"label": "UNKNOWN"}, refute) == READ_PDF
    assert paper_route([{"label": "MATCH"}], detail, {"label": REFUTE, "quote": None}) == READ_PDF
    assert paper_route([{"label": "MATCH"}], detail, refute) == REFUTE


def test_clef_gap_action_uses_other_papers_before_searching():
    skipped = {"title": "Out of scope", "route": SKIP}
    assert next_action([skipped]) == ("SEARCH_AGAIN", [])
    candidates = [{"title": str(i), "route": READ_PDF, "conditions": [{"label": "MATCH"}] * i}
                  for i in range(12)]
    assert next_action([skipped, *candidates]) == (READ_PDF, [str(i) for i in range(11, 1, -1)])
    assert next_action([*candidates, {"route": REFUTE}]) == (REFUTE, [])
    assert next_action([{"route": SUPPORT}, {"route": REFUTE}]) == ("REVIEW_CONFLICT", [])


def test_live_review_counts_missed_and_unnecessary_pdf_candidates():
    results = [{"model": "clef", "id": "gap", "next": "REFUTE", "papers": [
        {"paper_id": "W1", "title": "Needs PDF", "route": REFUTE},
        {"paper_id": "W2", "title": "Outside scope", "route": READ_PDF},
        {"paper_id": "W3", "title": "Uncertain", "route": SKIP},
    ]}]
    review = {"gap": {"next": READ_PDF, "papers": {"W1": READ_PDF, "W2": SKIP, "W3": None}}}
    score = score_review(results, review)["clef"]

    assert score["reviewed"] == 2 and score["correct"] == 0 and score["ungraded"] == 1
    assert score["next_correct"] == 0 and score["next_total"] == 1
    assert [p["title"] for p in score["missed_pdf"]] == ["Needs PDF"]
    assert [p["title"] for p in score["wrong_decisive"]] == ["Needs PDF"]
    assert [p["title"] for p in score["extra_pdf"]] == ["Outside scope"]


def test_named_paper_matching_uses_full_title_short_name_or_doi_without_substring_matches():
    original = {"title": "SegFormer: Simple and Efficient Design", "doi": "10.1000/paper", "paper_id": "W1"}
    derivative = {"title": "DWR-SegFormer for Kidney Segmentation", "doi": "10.1000/other", "paper_id": "W2"}
    papers = [original, derivative]

    assert matching_papers("SegFormer", papers) == [original]
    assert matching_papers("SegFormer: Simple and Efficient Design", papers) == [original]
    assert matching_papers("https://doi.org/10.1000/PAPER", papers) == [original]
    assert matching_papers("SegFormer", [derivative]) == []


def test_named_paper_ambiguity_does_not_triage_a_similar_candidate():
    papers = [
        {"title": "Method: One", "doi": None, "paper_id": "W1"},
        {"title": "Method: Two", "doi": None, "paper_id": "W2"},
    ]
    result = asyncio.run(evaluate_named_case(None, {"id": "case"}, papers, {"reference": "Method"}, "clef"))

    assert result["identity"]["status"] == "ambiguous"
    assert result["next"] == "SEARCH_AGAIN"
    assert result["pdf_candidates"] == []


def test_verified_versions_require_matching_authors_title_and_abstract():
    preprint = PaperMetadata(source_provider="openalex", external_id="W1", title="Same title",
                             authors=["A. Author", "B. Author"], abstract_text="The same abstract.",
                             source_url="https://arxiv.org/abs/2002.05709")
    published = preprint.model_copy(update={
        "external_id": "W2", "source_url": "https://example.org/paper",
        "metadata_json": '{"primary_location":{"version":"publishedVersion","source":{"type":"conference"}}}',
    })

    assert published_version([preprint, published]) == "W2"
    assert published_version([preprint, published.model_copy(update={"authors": ["Other author"]})]) is None
    assert published_version([preprint, published.model_copy(update={"abstract_text": "Different abstract."})]) is None
    assert published_version([preprint, published.model_copy(update={"source_url": "https://arxiv.org/abs/2102.05709"})]) is None
    assert published_version([preprint, published.model_copy(update={"metadata_json": None})]) is None
    assert published_version([preprint, None]) is None


def test_ambiguous_doi_stays_unresolved_even_with_supplied_version():
    papers = [{"title": "Same title", "doi": "10.1000/paper", "paper_id": key} for key in ("W1", "W2")]
    result = asyncio.run(evaluate_named_case(None, {"id": "case"}, papers, {"reference": "10.1000/paper"}, "clef", "W2"))

    assert result["identity"]["selected_id"] is None
    assert result["next"] == "SEARCH_AGAIN"


def test_replay_requires_current_abstract_and_a_verbatim_decisive_quote():
    case = {"id": "case", "gap": "Claim"}
    paper = {"paper_id": "W1", "abstract": "Original abstract."}
    row = {"paper_id": "W1", "route": REFUTE, "stance": {"quote": "Original abstract."}}
    replay = {"case": {"gap": "Claim", "papers": {"W1": {**paper, "decisions": {"clef": row}}}}}

    assert replay_paper(case, paper, "clef", replay) == row
    with pytest.raises(ValueError, match="current gap and abstract"):
        replay_paper(case, {**paper, "abstract": "Changed abstract."}, "clef", replay)
    row["stance"]["quote"] = "Invented quote."
    with pytest.raises(ValueError, match="absent"):
        replay_paper(case, paper, "clef", replay)


def test_verified_duplicate_does_not_use_two_pdf_slots(monkeypatch):
    from evals import m6_clef_live

    async def triage(_client, case, _abstracts, _model):
        assert [paper["paper_id"] for paper in case["papers"]] == ["W2"]
        return {"seconds": 1, "papers": [{"title": "Same title", "paper_id": "W2", "route": READ_PDF,
                                         "conditions": [{"label": "MATCH"}]}]}

    monkeypatch.setattr(m6_clef_live, "evaluate_clef_case", triage)
    papers = [{"title": "Same title", "doi": None, "paper_id": key, "abstract": "Abstract."} for key in ("W1", "W2")]
    result = asyncio.run(evaluate_named_case(None, {"id": "case"}, papers, {"reference": "Same title"}, "clef", "W2"))

    assert result["pdf_candidates"] == ["Same title"]
    assert result["identity"]["selected_id"] == "W2"
    assert result["papers"][0]["duplicate_of"] == "W2"
