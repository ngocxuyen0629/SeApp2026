"""Shared data models for the SEApp AI service."""
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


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
