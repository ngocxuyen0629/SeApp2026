"""Bounded source requests. Callers supply identifiers, never fetch URLs."""
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .openalex import OpenAlexClient
from .semanticscholar import SemanticScholarClient
from .identifiers import source_identifier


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


async def discover(request: SourceRequest):
    client = OpenAlexClient() if request.provider == "openalex" else SemanticScholarClient()
    if request.action == "recommend_papers":
        return await client.recommend(request.positive_ids, request.negative_ids, request.limit)
    identifier = source_identifier(request.provider, request.external_id)
    if request.action == "get_paper_details":
        paper = await client.get(identifier)
        return [paper] if paper else []
    return await client.related(identifier, request.relation, request.limit)
