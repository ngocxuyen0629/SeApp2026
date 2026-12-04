"""Input and output schemas for paper discovery."""
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator
from pydantic.alias_generators import to_camel

from ..core.paper_identity import source_identifier


class PaperMetadata(BaseModel):
    """Normalized paper metadata returned to the Java backend.

    Serialized with camelCase aliases so the payload matches the Java
    contract `com.seapp.dto.PaperMetadata` (Spring/Jackson default).
    """

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    source_provider: str
    external_id: str | None = None
    title: str | None = None
    authors: list[str] = []
    publication_year: int | None = None
    venue: str | None = None
    doi: str | None = None
    source_url: str | None = None
    abstract_text: str | None = None
    citation_count: int | None = None
    metadata_json: str | None = None


class ProfileSearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=8000)
    original_idea: str = Field(default='', max_length=8000)
    fields: dict = Field(default_factory=dict, max_length=40)
    cutoff: date | None = None
    limit: int = Field(default=20, ge=1, le=20)


class SearchScope(BaseModel):
    topic: str = Field(min_length=2, max_length=150)
    request: str = Field(min_length=2, max_length=1800)
    survey: StrictBool = True


class ScopePlan(BaseModel):
    relation: Literal['single', 'joint', 'independent', 'ambiguous']
    survey: StrictBool = True
    scopes: list[SearchScope] = Field(default_factory=list, max_length=3)
    literature_query: str | None = Field(default=None, min_length=2, max_length=500)


class SourceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["get_paper_details", "explore_citations", "recommend_papers"]
    provider: Literal["openalex", "semanticscholar"] = "openalex"
    external_id: str | None = Field(default=None, min_length=1, max_length=300)
    relation: Literal["citations", "references"] | None = None
    positive_ids: list[str] = Field(default_factory=list, max_length=10)
    negative_ids: list[str] = Field(default_factory=list, max_length=10)
    limit: int = Field(default=20, ge=1, le=50)

    @model_validator(mode="after")
    def valid_operation(self):
        if self.action == "recommend_papers":
            if self.provider != "semanticscholar" or not self.positive_ids or self.external_id or self.relation:
                raise ValueError("Recommendations require Semantic Scholar seeds")
            if set(self.positive_ids) & set(self.negative_ids):
                raise ValueError("Conflicting seeds")
            self.positive_ids = [source_identifier("semanticscholar", identifier) for identifier in self.positive_ids]
            self.negative_ids = [source_identifier("semanticscholar", identifier) for identifier in self.negative_ids]
        else:
            if not self.external_id or self.positive_ids or self.negative_ids:
                raise ValueError("Expected one source identifier")
            source_identifier(self.provider, self.external_id)
            if (self.action == "explore_citations") != (self.relation is not None):
                raise ValueError("Citation traversal requires a relation")
        return self


class ProfileBenchmarkRequest(BaseModel):
    fields: dict[str, object] = Field(max_length=40)

    def confirmed_profile(self):
        profile = {}
        for field, alias in (('research_problem', 'researchProblem'), ('context', 'context'),
                             ('outcome_measure', 'outcomeMeasure')):
            value = self.fields.get(field, self.fields.get(alias))
            if isinstance(value, dict):
                value = (value.get('value') if value.get('status') == 'CONFIRMED'
                         and not value.get('deferred') and not value.get('not_applicable') else None)
            if not isinstance(value, str) or not value.strip() or len(value) > 5000:
                if field == 'research_problem':
                    return None
                value = ''
            profile[field] = value.strip()
        return profile


class ProfileBenchmarkQuote(BaseModel):
    url: str
    quote: str


class ProfileBenchmarkEvidence(BaseModel):
    task: ProfileBenchmarkQuote
    data: ProfileBenchmarkQuote | None = None
    metric: ProfileBenchmarkQuote | None = None


class BenchmarkOrigin(BaseModel):
    title: str = Field(min_length=2, max_length=450)
    url: str = Field(min_length=8, max_length=1000)
    openalexId: str | None = None


class ProfileBenchmarkSuggestion(BaseModel):
    name: str
    originalPaperUrl: str
    reason: str
    evidence: ProfileBenchmarkEvidence
    origin: BenchmarkOrigin | None = None
