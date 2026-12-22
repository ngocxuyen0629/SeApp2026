"""Request-local M4 matrix and reversible references for M5 prompts."""
import json

from pydantic.alias_generators import to_snake

from .schemas import GenerateGapsRequest


def compact(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


_REFERENCES = {
    "paper_id", "source_paper_ids", "compared_paper_ids", "evidence_id", "evidence_ids",
    "supporting_evidence_ids", "counter_evidence_ids", "secondary_evidence_ids",
    "missing_evidence_ids", "unexpected_evidence_ids", "missing_contradicting_evidence_ids",
}


def translate_refs(value, mapping, reference=None):
    """Translate only structured source IDs, never text, candidate IDs or question IDs."""
    if isinstance(value, dict):
        return {k: translate_refs(v, mapping, to_snake(k)) for k, v in value.items()}
    if isinstance(value, list):
        return [translate_refs(v, mapping, reference) for v in value]
    if reference in _REFERENCES and isinstance(value, str):
        kind = "P" if "paper" in reference else "E"
        return mapping.get((kind, value), value)
    return value


class PromptContext:
    def __init__(self, request: GenerateGapsRequest):
        self.aliases = {}
        self.evidence = {}
        self.context = request.context.model_dump(mode="json", by_alias=True, exclude={"profile_id"},
                                                  exclude_none=True)
        rows = []
        for i, paper in enumerate(request.papers, 1):
            self.aliases["P", str(paper.paper_id)] = f"P{i}"
            for excerpt in paper.evidence:
                self.aliases["E", str(excerpt.evidence_id)] = f"E{len(self.evidence) + 1}"
                self.evidence[excerpt.evidence_id] = excerpt.model_dump(mode="json", by_alias=True, exclude_none=True)
            row = paper.model_dump(mode="json", by_alias=True, exclude={"analysis_id", "evidence"})
            row["evidence"] = [self.evidence[e.evidence_id] for e in paper.evidence]
            rows.append(translate_refs(row, self.aliases))
        self.originals = {(kind, alias): original for (kind, original), alias in self.aliases.items()}
        self.matrix = compact({"snapshot": {"maxGaps": request.max_gaps, "context": self.context,
                                            "papers": rows}})

    def brief(self, retained):
        ids = {e for c in retained for p in c.premises for e in p.evidence_ids}
        ids.update(e for c in retained for e in c.counter_evidence_ids)
        return {"context": self.context, "evidence": [v for k, v in self.evidence.items() if k in ids]}
