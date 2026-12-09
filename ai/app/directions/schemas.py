"""HTTP and internal schemas for gap verification (M6).

Serialized with camelCase aliases to match contract
`com.seapp.ai.AiGapVerification` on the Java backend.
"""

from pydantic import BaseModel, ConfigDict, Field as PydField
from pydantic.alias_generators import to_camel

from app.core.citation_anchors import CitationAnchor


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class GapInput(CamelModel):
    title: str
    description: str
    gap_type: str = "OTHER"


class GapEvidenceInput(CamelModel):
    text: str
    paper_title: str | None = None
    evidence_id: str | None = None


class ExistingDirection(CamelModel):
    title: str
    research_question: str = ""
    method: str = ""


class VerifyGapRequest(CamelModel):
    gap: GapInput
    gap_evidence: list[GapEvidenceInput] = []
    profile_summary: str = ""
    max_queries: int = PydField(default=3, ge=1, le=6)
    max_papers: int = PydField(default=8, ge=1, le=30)
    has_direction_drafts: bool = False
    existing_directions: list[ExistingDirection] = PydField(default_factory=list)
    discovery_questions: list[str] = PydField(default_factory=list)


STANCES = ("SUPPORTING", "CONTRADICTING", "CONTEXTUAL")
VERDICTS = ("EVIDENCE_SUPPORTED", "UNSUPPORTED", "CONTRADICTED", "NEEDS_REVIEW")


class FoundPaper(CamelModel):
    provider: str
    external_id: str | None = None
    title: str
    year: int | None = None
    venue: str | None = None
    doi: str | None = None
    url: str | None = None
    stance: str = "CONTEXTUAL"
    claim: str = ""
    quote: str | None = None
    pdf_page: int | None = PydField(default=None, ge=1)
    location: str | None = None
    section_url: str | None = None
    confidence: float = 0.0


class QueryItem(CamelModel):
    query: str
    purpose: str = ""


class ScoreItem(CamelModel):
    value: int | None = PydField(ge=1, le=5, strict=True)
    rationale: str = ""


class DirectionItem(CamelModel):
    title: str
    research_question: str
    rationale: str = ""
    method: str = ""
    resources: list[str] = []
    contribution: str = ""
    uncertainties: list[str] = []
    novelty: ScoreItem | None = None
    feasibility: ScoreItem | None = None
    impact: ScoreItem | None = None
    citation_anchors: list[CitationAnchor] = PydField(default_factory=list)


class VerifyGapResponse(CamelModel):
    queries: list[QueryItem] = []
    papers: list[FoundPaper] = []
    verdict: str = "NEEDS_REVIEW"
    reasoning_summary: str = ""
    known_limitations: list[str] = []
    insufficient_evidence: bool = False
    novelty: ScoreItem | None = None
    feasibility: ScoreItem | None = None
    impact: ScoreItem | None = None
    directions: list[DirectionItem] = []
    iterations: int = 0
    stop_reason: str = ""
    citation_anchors: list[CitationAnchor] = PydField(default_factory=list)
