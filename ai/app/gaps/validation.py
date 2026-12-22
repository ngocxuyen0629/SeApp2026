"""Validate references against the immutable snapshot, never against outside papers."""
import re
from typing import Any
from uuid import UUID

from pydantic.alias_generators import to_snake

from app.core.citation_anchors import validated_anchors

from .schemas import (BriefAnnotationsOutput, Candidate, ComparisonOutput, DraftOutput, Gap, GenerateGapsRequest,
                         GenerateGapsResponse, Provenance)


class GapValidationError(ValueError):
    def __init__(self, code: str, *, fatal: bool = False, details: list[dict] | None = None,
                 candidate_id: str | None = None):
        super().__init__(code)
        self.code = code
        self.fatal = fatal
        self.details = details
        self.candidate_id = candidate_id


def source_index(request: GenerateGapsRequest):
    return {e.evidence_id: (paper, e) for paper in request.papers for e in paper.evidence}


def secondary_evidence_ids(request: GenerateGapsRequest) -> set[UUID]:
    return {eid for p in request.papers for eid in p.related_work.evidence_ids} | {
        e.evidence_id for p in request.papers for e in p.evidence
        if re.sub(r"[\s_]", "", e.field).casefold() == "relatedwork"}


def validate_source_references(raw: Any, request: GenerateGapsRequest):
    """Check raw IDs before schema repair so malformed structure cannot hide a fake ID."""
    evidence_ids = set(source_index(request))
    paper_ids = {p.paper_id for p in request.papers}
    evidence_keys = {"evidenceId", "evidenceIds", "supportingEvidenceIds", "counterEvidenceIds", "secondaryEvidenceIds"}
    paper_keys = {"sourcePaperIds", "comparedPaperIds"}
    evidence_keys |= {to_snake(key) for key in evidence_keys}
    paper_keys |= {to_snake(key) for key in paper_keys}

    def walk(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if key in {"citationAnchors", "citation_anchors"}:
                    continue  # Optional inline links are filtered against this gap's linked excerpts below.
                if key in evidence_keys | paper_keys:
                    values = item if isinstance(item, list) else [item]
                    allowed = evidence_ids if key in evidence_keys else paper_ids
                    for reference in values:
                        try:
                            valid = UUID(str(reference)) in allowed
                        except (ValueError, TypeError, AttributeError):
                            valid = False
                        if not valid:
                            raise GapValidationError("SOURCE_REFERENCE_OUTSIDE_SNAPSHOT", fatal=True)
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)

    walk(raw)


def validate_candidate(candidate: Candidate, request: GenerateGapsRequest):
    index = source_index(request)
    validate_source_references(candidate.model_dump(mode="json", by_alias=True), request)
    missing = {"unknown", "not reported", "not_reported", "n/a", ""}
    for premise in candidate.premises:
        if all(index[e][1].text.strip().lower().rstrip(".") in missing for e in premise.evidence_ids):
            raise GapValidationError("MISSING_REPORTING_IS_NOT_A_PREMISE", fatal=True)
        if set(premise.evidence_ids) & secondary_evidence_ids(request) and premise.source_kind != "SECONDARY_REPORT":
            raise GapValidationError("RELATED_WORK_REQUIRES_SECONDARY_PROVENANCE", fatal=True)


def validate_comparison(output: ComparisonOutput, candidates: list[Candidate], request: GenerateGapsRequest):
    initial = {c.candidate_id for c in candidates}
    decisions = [d.candidate_id for d in output.decisions]
    if len(decisions) != len(set(decisions)) or set(decisions) != initial:
        raise GapValidationError("COMPARISON_MUST_ADDRESS_EVERY_CANDIDATE", fatal=True)
    by_id = {d.candidate_id: d for d in output.decisions}
    if len(output.retained_candidates) > request.max_gaps:
        raise GapValidationError("TOO_MANY_RETAINED_CANDIDATES", fatal=True)
    for decision in output.decisions:
        if not set(decision.source_candidate_ids) <= initial:
            raise GapValidationError("UNKNOWN_MERGE_CANDIDATE", fatal=True)
        if decision.action == "MERGE" and (len(set(decision.source_candidate_ids)) < 2 or decision.candidate_id not in decision.source_candidate_ids):
            raise GapValidationError("MERGE_REQUIRES_REAL_SOURCE_CANDIDATES", fatal=True)
    used = set()
    for retained in output.retained_candidates:
        sources = set(retained.source_candidate_ids)
        if not sources <= initial or len(sources) != len(retained.source_candidate_ids):
            raise GapValidationError("UNKNOWN_OR_DUPLICATE_CANDIDATE_SOURCE", fatal=True)
        if retained.action == "SYNTHESIZED":
            if sources:
                raise GapValidationError("SYNTHESIZED_CANDIDATE_HAS_NO_PRIOR_ID", fatal=True)
            if not (retained.comparison_summary or "").strip():
                raise GapValidationError("SYNTHESIZED_COMPARISON_REASON_REQUIRED", fatal=True)
        elif retained.action == "MERGE":
            if len(sources) < 2 or any(by_id[s].action != "MERGE" for s in sources):
                raise GapValidationError("INVALID_MERGE_DECISION", fatal=True)
        elif len(sources) != 1 or any(by_id[s].action != retained.action for s in sources):
            raise GapValidationError("RETAINED_CANDIDATE_DECISION_MISMATCH", fatal=True)
        if used & sources:
            raise GapValidationError("CANDIDATE_RETAINED_MORE_THAN_ONCE", fatal=True)
        used |= sources
    if used != {d.candidate_id for d in output.decisions if d.action != "DROP"}:
        raise GapValidationError("RETAINED_CANDIDATE_COVERAGE_MISMATCH", fatal=True)
    if not output.retained_candidates and not (output.no_gap_reason or "").strip():
        raise GapValidationError("EMPTY_COMPARISON_REQUIRES_REASON", fatal=True)


def assemble_draft(request: GenerateGapsRequest, retained: list[Candidate], annotations: BriefAnnotationsOutput) -> DraftOutput:
    ids = [a.candidate_id for a in annotations.gaps]
    kept = {c.candidate_id for c in retained}
    if len(ids) != len(set(ids)) or not set(ids) <= kept:
        raise GapValidationError("BRIEF_CANDIDATE_COVERAGE_MISMATCH", fatal=True)
    if set(ids) != kept:
        raise GapValidationError("BRIEF_MUST_COVER_RETAINED_CANDIDATES")
    by_id = {a.candidate_id: a for a in annotations.gaps}
    index = source_index(request)
    gaps = []
    for c in retained:
        a = by_id[c.candidate_id].model_dump(mode="json", by_alias=True)
        evidence = {e for p in c.premises for e in p.evidence_ids}
        papers = {index[e][0].paper_id for e in evidence}
        brief = {"schemaVersion": 1, "claim": c.claim, "scope": c.scope.model_dump(mode="json", by_alias=True),
                 "premises": [p.model_dump(mode="json", by_alias=True) for p in c.premises],
                 "assumptions": [v.model_dump(mode="json", by_alias=True) for v in c.assumptions],
                 "citationAnchors": a["citationAnchors"],
                 **{k: a[k] for k in ("inferenceSummary", "verificationQuestions", "refutationCriteria")},
                 "internalComparison": {"summary": c.comparison_summary or "Compared against supplied evidence.",
                     "counterEvidenceIds": list(c.counter_evidence_ids), "unresolvedIssues": a["unresolvedIssues"]},
                 "provenance": {"basis": "SINGLE_PAPER" if len(papers) == 1 else "CROSS_PAPER",
                     "sourcePaperIds": list(papers), "comparedPaperIds": [p.paper_id for p in request.papers],
                     "secondaryEvidenceIds": list(evidence & secondary_evidence_ids(request))}}
        gaps.append({"candidateId": c.candidate_id, "title": c.title, "description": c.description,
                     "gapType": c.gap_type, "claimOrigin": c.claim_origin, "knownLimitations": c.known_limitations,
                     **{k: a[k] for k in ("reasoningSummary", "evidenceLinks", "questions", "potentialDirections")},
                     "verificationBrief": brief})
    return DraftOutput.model_validate({"gaps": gaps})


def input_warnings(request: GenerateGapsRequest) -> list[str]:
    warnings = []
    if request.context.profile_missing:
        warnings.append("Problem profile is missing; relevance uses the original idea and domain.")
    if len(request.papers) == 1:
        warnings.append("Comparison is limited to one supplied paper; no global novelty claim has been verified.")
    if any(p.scope == "ABSTRACT" for p in request.papers):
        warnings.append("Some supplied evidence is limited to an abstract.")
    return warnings


def validate_draft(raw: dict, request: GenerateGapsRequest, candidates: list[Candidate], *, model: str,
                   prompt_version: str, graph_version: str) -> GenerateGapsResponse:
    validate_source_references(raw, request)
    output = DraftOutput.model_validate(raw)
    kept = {c.candidate_id: c for c in candidates}
    index = source_index(request)
    all_papers = {p.paper_id for p in request.papers}
    gaps = []
    seen = set()
    included = set()
    link_errors = []
    for gap in output.gaps:
        candidate = kept.get(gap.candidate_id)
        if candidate is None:
            raise GapValidationError("GAP_REFERENCES_DROPPED_OR_UNKNOWN_CANDIDATE", fatal=True)
        brief = gap.verification_brief
        if ({a.id: a.statement for a in brief.assumptions} != {a.id: a.statement for a in candidate.assumptions}
                or brief.premises != candidate.premises):
            raise GapValidationError("BRIEF_CHANGED_RETAINED_FACTS", fatal=True)
        if brief.claim != candidate.claim or brief.scope != candidate.scope or gap.claim_origin != candidate.claim_origin:
            raise GapValidationError("BRIEF_CHANGED_RETAINED_CLAIM_OR_SCOPE", fatal=True)
        validate_candidate(Candidate(**{**candidate.model_dump(), "premises": brief.premises}), request)
        premises = {p.id: p for p in brief.premises}
        assumptions = {a.id: a for a in brief.assumptions}
        questions = {q.id: q for q in brief.verification_questions}
        local_ids = [p.id for p in brief.premises] + [a.id for a in brief.assumptions] + [q.id for q in brief.verification_questions]
        if len(local_ids) != len(set(local_ids)):
            raise GapValidationError("DUPLICATE_LOCAL_ID", candidate_id=gap.candidate_id)
        if not any(q.target_kind == "CLAIM" for q in questions.values()):
            raise GapValidationError("CLAIM_QUESTION_REQUIRED", candidate_id=gap.candidate_id)
        for question in questions.values():
            if question.target_kind == "CLAIM" and question.target_id is not None:
                raise GapValidationError("CLAIM_QUESTION_TARGET_MUST_BE_NULL", candidate_id=gap.candidate_id)
            if question.target_kind == "PREMISE" and question.target_id not in premises:
                raise GapValidationError("UNKNOWN_PREMISE_TARGET", candidate_id=gap.candidate_id)
            if question.target_kind == "ASSUMPTION" and question.target_id not in assumptions:
                raise GapValidationError("UNKNOWN_ASSUMPTION_TARGET", candidate_id=gap.candidate_id)
        assumption_targets = {q.target_id for q in questions.values() if q.target_kind == "ASSUMPTION"}
        if not set(assumptions) <= assumption_targets:
            raise GapValidationError("ASSUMPTION_QUESTION_REQUIRED", candidate_id=gap.candidate_id)
        criterion_targets = {c.question_id for c in brief.refutation_criteria}
        if criterion_targets != set(questions):
            raise GapValidationError("EVERY_QUESTION_REQUIRES_CRITERION", candidate_id=gap.candidate_id)
        premise_ids = {e for p in premises.values() for e in p.evidence_ids}
        retained_premise_ids = {e for p in candidate.premises for e in p.evidence_ids}
        if premise_ids != retained_premise_ids:
            raise GapValidationError("BRIEF_CHANGED_RETAINED_PREMISE_SOURCES", fatal=True)
        counters = set(brief.internal_comparison.counter_evidence_ids)
        if not set(candidate.counter_evidence_ids) <= counters:
            raise GapValidationError("BRIEF_DROPPED_COMPARISON_COUNTEREVIDENCE", fatal=True)
        links = {(link.evidence_id, link.relation): link for link in gap.evidence_links}
        linked_ids = {key[0] for key in links}
        missing = premise_ids - linked_ids
        unexpected = linked_ids - premise_ids - counters
        missing_counters = {e for e in counters if (e, "CONTRADICTING") not in links}
        if missing or unexpected:
            link_errors.append({
                "code": "EVIDENCE_LINK_PREMISE_COVERAGE_MISMATCH",
                "candidateId": gap.candidate_id,
                "missingEvidenceIds": sorted(map(str, missing)),
                "unexpectedEvidenceIds": sorted(map(str, unexpected)),
            })
        if missing_counters:
            link_errors.append({
                "code": "COUNTEREVIDENCE_REQUIRES_CONTRADICTING_LINK",
                "candidateId": gap.candidate_id,
                "missingContradictingEvidenceIds": sorted(map(str, missing_counters)),
            })
        if missing or unexpected or missing_counters:
            continue
        if not any((e, "SUPPORTING") in links for e in premise_ids):
            raise GapValidationError("SUPPORTING_PREMISE_LINK_REQUIRED")
        if any(link.relation == "CONTRADICTING" and link.evidence_id not in counters for link in gap.evidence_links):
            raise GapValidationError("CONTRADICTING_LINK_REQUIRES_COUNTEREVIDENCE")
        if any(d.question_index is not None and d.question_index >= len(gap.questions) for d in gap.potential_directions):
            raise GapValidationError("INVALID_QUESTION_INDEX", candidate_id=gap.candidate_id)
        if set(brief.provenance.compared_paper_ids) != all_papers:
            raise GapValidationError("COMPARISON_MUST_COVER_INPUT_PAPERS")
        source_papers = {index[e][0].paper_id for e in premise_ids}
        secondary = {e for p in premises.values() if p.source_kind == "SECONDARY_REPORT" for e in p.evidence_ids}
        brief.provenance = Provenance(basis="SINGLE_PAPER" if len(source_papers) == 1 else "CROSS_PAPER",
                                      source_paper_ids=sorted(source_papers, key=str),
                                      compared_paper_ids=sorted(all_papers, key=str),
                                      secondary_evidence_ids=sorted(secondary, key=str))
        gap.evidence_links = list(links.values())
        citable = {str(eid) for eid in linked_ids if index[eid][1].text.strip()}
        brief.citation_anchors = validated_anchors(
            [anchor.model_dump() for anchor in brief.citation_anchors],
            [gap.reasoning_summary, *gap.known_limitations],
            citable,
        )
        for direction in gap.potential_directions:
            direction.citation_anchors = validated_anchors(
                [anchor.model_dump() for anchor in direction.citation_anchors],
                [direction.rationale, direction.proposed_method or ""],
                citable,
            )
        identity = (re.sub(r"\s+", " ", gap.title).strip().casefold(), frozenset(linked_ids))
        included.add(gap.candidate_id)
        if identity not in seen:
            gaps.append(Gap.model_validate(gap.model_dump(exclude={"candidate_id"})))
            seen.add(identity)
    if link_errors:
        raise GapValidationError(link_errors[0]["code"], details=link_errors)
    if included != set(kept):
        raise GapValidationError("BRIEF_MUST_COVER_RETAINED_CANDIDATES")
    if len(gaps) > request.max_gaps:
        raise GapValidationError("TOO_MANY_GAPS")
    if not gaps and not (output.no_gap_reason or "").strip():
        raise GapValidationError("EMPTY_OUTPUT_REQUIRES_REASON")
    warnings = output.warnings + input_warnings(request)
    return GenerateGapsResponse(model=model, prompt_version=prompt_version, graph_version=graph_version,
                                warnings=list(dict.fromkeys(warnings)), no_gap_reason=output.no_gap_reason,
                                workflow_trace=[], gaps=gaps)
