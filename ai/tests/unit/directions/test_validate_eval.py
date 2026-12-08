import asyncio

from app.directions.schemas import FoundPaper
from app.directions.service import VerificationEngine
from app.papers.schemas import PaperMetadata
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
