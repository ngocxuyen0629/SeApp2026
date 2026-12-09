"""Exact prose-to-excerpt links shared by discovery and verification."""

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class CitationAnchor(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)
    text: str
    evidence_ids: list[str]


def validated_anchors(items, passages: list[str], excerpt_ids: set[str]) -> list[CitationAnchor]:
    anchors = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        text, ids = item.get("text"), item.get("evidence_ids")
        if not isinstance(text, str) or not text.strip() or not isinstance(ids, list):
            continue
        if sum(passage.count(text) for passage in passages) != 1:
            continue
        verified_ids = list(dict.fromkeys(ref for ref in ids if isinstance(ref, str) and ref in excerpt_ids))
        if verified_ids:
            anchors.append(CitationAnchor(text=text, evidence_ids=verified_ids))
    return anchors
