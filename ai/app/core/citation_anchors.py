"""Exact prose-to-excerpt links shared by discovery and verification."""

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class CitationAnchor(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)
    text: str
    evidence_ids: list[str]


def validated_anchors(
    items, passages: list[str], excerpt_ids: set[str], *, errors: list[str] | None = None,
) -> list[CitationAnchor]:
    anchors = []
    if not isinstance(items, list) or not items:
        if errors is not None:
            errors.append("citation_anchors is missing, empty, or not a list.")
        return anchors
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            if errors is not None:
                errors.append(f"citation_anchors[{index}] must be an object.")
            continue
        text, ids = item.get("text"), item.get("evidence_ids")
        if not isinstance(text, str) or not text.strip() or not isinstance(ids, list):
            if errors is not None:
                errors.append(f"citation_anchors[{index}] requires nonblank text and a list of evidence_ids.")
            continue
        count = sum(passage.count(text) for passage in passages)
        if count != 1:
            if errors is not None:
                errors.append(
                    f"citation_anchors[{index}].text {text!r} occurs {count} times in the direction prose; "
                    "it must occur exactly once."
                )
            continue
        verified_ids = list(dict.fromkeys(ref for ref in ids if isinstance(ref, str) and ref in excerpt_ids))
        if verified_ids:
            anchors.append(CitationAnchor(text=text, evidence_ids=verified_ids))
        elif errors is not None:
            errors.append(
                f"citation_anchors[{index}].evidence_ids {ids!r} contains no allowed excerpt ID for text {text!r}."
            )
    return anchors
