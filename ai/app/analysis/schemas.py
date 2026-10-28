"""Request/response contract of the paper analysis endpoint."""
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

# Same keys and order as PaperAnalysisService.FIELDS in the backend.
FIELDS: dict[str, str] = {
    "research_problem": "The problem the paper addresses.",
    "research_objective": "The stated aim, research question or hypothesis.",
    "target_context": "Domain, population or setting the work targets.",
    "methodology": "Approach, model or study design actually used.",
    "dataset_or_sample": "Datasets, corpora or participant sample used.",
    "evaluation_metrics": "Metrics or measures used to evaluate. Put each one in `items`.",
    "main_findings": "Principal results the authors report.",
    "limitations": "Limitations the authors state or that the text clearly shows.",
    "future_work": "Future work the authors propose.",
}


class _Model(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class AnalyzeRequest(_Model):
    paper_id: UUID | None = None
    title: str
    abstract_text: str | None = None
    authors: list[str] | None = None
    year: int | None = None
    venue: str | None = None
    doi: str | None = None
    full_text: str | None = None
    source_url: str | None = None
    # When true and no full_text is supplied, try to fetch an open-access PDF by DOI / source_url.
    allow_full_text: bool = False
    scope: Literal["METADATA", "ABSTRACT", "FULL_TEXT"] = "ABSTRACT"


class Quote(BaseModel):
    text: str
    location: str | None = None


class FieldResult(BaseModel):
    value: str | None = None
    items: list[str] = []
    evidence: list[Quote] = []
    confidence: float | None = None


class AnalyzeResponse(BaseModel):
    fields: dict[str, FieldResult]
    confidence: float
    # What the extraction was really based on (lower than requested when no full text was found).
    scope: Literal["METADATA", "ABSTRACT", "FULL_TEXT"] = "ABSTRACT"
