from uuid import uuid4

from app.gaps.nodes import keep_original_candidates
from app.gaps.schemas import Candidate, ComparisonOutput

EVIDENCE = str(uuid4())


def draft(claim):
    return {"title": "Voluntary turns", "description": "d", "gapType": "CONTEXT", "claimOrigin": "POTENTIAL_GAP",
            "claim": claim, "scope": {"problem": "p"}, "relevanceReason": "r",
            "premises": [{"id": "p1", "statement": "s", "evidenceIds": [EVIDENCE], "sourceKind": "DIRECT"}]}


def comparison(action, claim, sources=("c1",)):
    return ComparisonOutput.model_validate({
        "decisions": [{"candidateId": "c1", "action": action, "reason": "why"}],
        "retainedCandidates": [{"action": action, "sourceCandidateIds": list(sources), "candidate": draft(claim)}]})


def test_keep_takes_our_copy_of_the_candidate():
    original = Candidate(**draft("Original claim, exactly."), candidate_id="c1")
    out = comparison("KEEP", "Original claim exactly")  # the model dropped a comma
    keep_original_candidates(out, [original])
    assert out.retained_candidates[0].candidate.claim == "Original claim, exactly."


def test_narrow_keeps_the_model_rewrite():
    original = Candidate(**draft("Broad claim."), candidate_id="c1")
    out = comparison("NARROW", "Narrower claim.")
    keep_original_candidates(out, [original])
    assert out.retained_candidates[0].candidate.claim == "Narrower claim."


def test_keep_with_an_unknown_source_is_left_for_validation():
    original = Candidate(**draft("Claim."), candidate_id="c1")
    out = comparison("KEEP", "Other claim.", sources=("c9",))
    keep_original_candidates(out, [original])
    assert out.retained_candidates[0].candidate.claim == "Other claim."
