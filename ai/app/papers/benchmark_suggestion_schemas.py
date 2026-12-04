"""Contracts for profile-based benchmark suggestions."""
from pydantic import BaseModel, Field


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
