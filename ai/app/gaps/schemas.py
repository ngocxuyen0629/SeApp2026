"""M5 wire contracts and typed intermediate outputs; candidate IDs stay request-local."""
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from pydantic.alias_generators import to_camel

from app.core.citation_anchors import CitationAnchor

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
GapType = Literal["THEORETICAL", "METHODOLOGICAL", "DATASET", "CONTEXT", "POPULATION", "EVALUATION", "REPRODUCIBILITY", "APPLICATION", "OTHER"]
ClaimOrigin = Literal["POTENTIAL_GAP", "EXPLICIT_LIMITATION"]
Action = Literal["KEEP", "DROP", "NARROW", "MERGE"]


class Contract(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class GapContext(Contract):
    original_idea: Text
    domain: str | None = None
    profile_id: UUID | None = None
    profile_version: int | None = None
    profile_data: dict[str, Any] | None = None
    profile_missing: bool
    selection_mode: Literal["ALL", "EXPLICIT"] | None = None
    clarification_status: str | None = None


class RelatedWork(Contract):
    value: str | None = None
    reported: bool = False
    evidence_ids: list[UUID] = Field(default_factory=list)

    @model_validator(mode="after")
    def unreported_has_no_content(self):
        if not self.reported and (self.value is not None or self.evidence_ids):
            raise ValueError("Unreported related work must have null value and no evidence IDs")
        return self


class SourceEvidence(Contract):
    evidence_id: UUID
    field: Text
    text: Text
    location: str | None = None
    type: str | None = None
    verification_status: str | None = None


class PaperInput(Contract):
    paper_id: UUID
    title: Text
    analysis_id: UUID
    analysis_version: int = Field(ge=1)
    scope: Literal["FULL_TEXT", "ABSTRACT", "UPLOADED_PDF"]
    related_work: RelatedWork = Field(default_factory=RelatedWork)
    fields: dict[str, Any]
    evidence: list[SourceEvidence] = Field(min_length=1)

    @model_validator(mode="after")
    def related_evidence_belongs_to_paper(self):
        ids = {e.evidence_id for e in self.evidence}
        if not set(self.related_work.evidence_ids) <= ids:
            raise ValueError("Related work evidence must belong to its reporting paper")
        return self


class GenerateGapsRequest(Contract):
    run_id: UUID
    max_gaps: int = Field(default=5, ge=1, le=10)
    context: GapContext
    papers: list[PaperInput] = Field(min_length=1, max_length=10)

    @model_validator(mode="after")
    def unique_sources(self):
        paper_ids = [p.paper_id for p in self.papers]
        evidence_ids = [e.evidence_id for p in self.papers for e in p.evidence]
        if len(paper_ids) != len(set(paper_ids)) or len(evidence_ids) != len(set(evidence_ids)):
            raise ValueError("Duplicate paper or evidence IDs in snapshot")
        return self


class Scope(Contract):
    problem: Text
    population: str | None = None
    context: str | None = None
    method: str | None = None
    dataset: str | None = None
    outcome: str | None = None


class Premise(Contract):
    id: Text
    statement: Text
    evidence_ids: list[UUID] = Field(min_length=1)
    source_kind: Literal["DIRECT", "SECONDARY_REPORT"]


class Assumption(Contract):
    id: Text
    statement: Text


class CandidateDraft(Contract):
    title: Text = Field(max_length=500)
    description: Text
    gap_type: GapType
    claim_origin: ClaimOrigin
    claim: Text
    scope: Scope
    premises: list[Premise] = Field(min_length=1)
    assumptions: list[Assumption] = Field(default_factory=list)
    relevance_reason: Text
    known_limitations: list[str] = Field(default_factory=list)


class Candidate(CandidateDraft):
    candidate_id: Text
    counter_evidence_ids: list[UUID] = Field(default_factory=list)
    comparison_summary: str | None = None


class CandidateGeneration(Contract):
    candidates: list[CandidateDraft]


class ComparisonDecision(Contract):
    candidate_id: Text
    action: Action
    reason: Text
    supporting_evidence_ids: list[UUID] = Field(default_factory=list)
    counter_evidence_ids: list[UUID] = Field(default_factory=list)
    source_candidate_ids: list[str] = Field(default_factory=list)


class RetainedCandidate(Contract):
    action: Literal["KEEP", "NARROW", "MERGE", "SYNTHESIZED"]
    source_candidate_ids: list[str]
    candidate: CandidateDraft | None = None
    counter_evidence_ids: list[UUID] = Field(default_factory=list)
    comparison_summary: str | None = None

    @model_validator(mode="after")
    def require_candidate_for_revisions(self):
        if self.action != "KEEP" and self.candidate is None:
            raise ValueError("A revised or synthesized candidate requires a draft")
        return self


class ComparisonOutput(Contract):
    decisions: list[ComparisonDecision]
    retained_candidates: list[RetainedCandidate]
    no_gap_reason: str | None = None


class ComparisonResult(ComparisonOutput):
    candidates: list[Candidate]


class VerificationQuestion(Contract):
    id: Text
    question: Text
    target_kind: Literal["CLAIM", "PREMISE", "ASSUMPTION"]
    target_id: str | None = None


class RefutationCriterion(Contract):
    question_id: Text
    observation: Text
    effect: Literal["REFUTE", "NARROW", "WEAKEN"]
    scope_match: Text


class InternalComparison(Contract):
    summary: Text
    counter_evidence_ids: list[UUID] = Field(default_factory=list)
    unresolved_issues: list[str] = Field(default_factory=list)


class Provenance(Contract):
    basis: Literal["SINGLE_PAPER", "CROSS_PAPER"]
    source_paper_ids: list[UUID]
    compared_paper_ids: list[UUID]
    secondary_evidence_ids: list[UUID] = Field(default_factory=list)


class VerificationBrief(Contract):
    schema_version: Literal[1]
    claim: Text
    scope: Scope
    premises: list[Premise] = Field(min_length=1)
    inference_summary: Text
    assumptions: list[Assumption]
    verification_questions: list[VerificationQuestion] = Field(min_length=1)
    refutation_criteria: list[RefutationCriterion] = Field(min_length=1)
    internal_comparison: InternalComparison
    provenance: Provenance
    citation_anchors: list[CitationAnchor] = Field(default_factory=list)


class EvidenceLink(Contract):
    evidence_id: UUID
    relation: Literal["SUPPORTING", "CONTRADICTING", "CONTEXTUAL"]
    explanation: Text


class ResearchQuestion(Contract):
    text: Text
    rationale: Text


class PotentialDirection(Contract):
    title: Text
    rationale: Text
    proposed_method: str | None = None
    question_index: int | None = Field(default=None, ge=0)
    citation_anchors: list[CitationAnchor] = Field(default_factory=list)


class Gap(Contract):
    title: Text = Field(max_length=500)
    description: Text
    gap_type: GapType
    claim_origin: ClaimOrigin
    reasoning_summary: Text
    known_limitations: list[str]
    verification_brief: VerificationBrief
    evidence_links: list[EvidenceLink] = Field(min_length=1)
    questions: list[ResearchQuestion]
    potential_directions: list[PotentialDirection]


class DraftGap(Gap):
    candidate_id: Text


class DraftOutput(Contract):
    warnings: list[str] = Field(default_factory=list)
    no_gap_reason: str | None = None
    gaps: list[DraftGap]


class BriefAnnotations(Contract):
    candidate_id: Text
    reasoning_summary: Text
    inference_summary: Text
    evidence_links: list[EvidenceLink] = Field(min_length=1)
    questions: list[ResearchQuestion]
    potential_directions: list[PotentialDirection]
    verification_questions: list[VerificationQuestion] = Field(min_length=1)
    refutation_criteria: list[RefutationCriterion] = Field(min_length=1)
    unresolved_issues: list[str] = Field(default_factory=list)
    citation_anchors: list[CitationAnchor] = Field(default_factory=list)


class BriefAnnotationsOutput(Contract):
    gaps: list[BriefAnnotations]


class LinkAssessment(Contract):
    slot: Text
    relation: Literal["SUPPORTING", "CONTRADICTING", "CONTEXTUAL"]
    explanation: Text


class PlannedBrief(Contract):
    candidate_id: Text
    assessments: list[LinkAssessment]
    reasoning_summary: Text
    inference_summary: Text
    questions: list[ResearchQuestion]
    potential_directions: list[PotentialDirection]
    verification_questions: list[VerificationQuestion] = Field(min_length=1)
    refutation_criteria: list[RefutationCriterion] = Field(min_length=1)
    unresolved_issues: list[str] = Field(default_factory=list)
    citation_anchors: list[CitationAnchor] = Field(default_factory=list)


class PlannedBriefOutput(Contract):
    gaps: list[PlannedBrief]


class BriefPatch(Contract):
    candidate_id: Text
    assessments: list[LinkAssessment] | None = None
    citation_anchors: list[CitationAnchor] | None = None
    potential_directions: list[PotentialDirection] | None = None
    verification_questions: list[VerificationQuestion] | None = None
    refutation_criteria: list[RefutationCriterion] | None = None
    questions: list[ResearchQuestion] | None = None
    reasoning_summary: Text | None = None
    inference_summary: Text | None = None
    unresolved_issues: list[str] | None = None


class BriefPatchOutput(Contract):
    gaps: list[BriefPatch] = Field(min_length=1)


class WorkflowTraceEntry(Contract):
    order: int
    node: str
    attempt: int
    status: Literal["COMPLETED", "FAILED", "SKIPPED"]
    started_at: datetime
    completed_at: datetime
    duration_ms: int
    output: dict[str, Any] | None = None
    error_code: str | None = None


class GenerateGapsResponse(Contract):
    schema_version: Literal[1] = 1
    model: str
    prompt_version: str
    graph_version: str
    warnings: list[str]
    no_gap_reason: str | None = None
    workflow_trace: list[WorkflowTraceEntry]
    gaps: list[Gap]
