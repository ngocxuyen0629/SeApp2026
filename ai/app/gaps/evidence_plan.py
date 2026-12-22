"""Bind assessments to retained sources and constrain repairs to failed fields."""
from copy import deepcopy

from .schemas import BriefPatchOutput, Candidate, PlannedBrief, PlannedBriefOutput
from .validation import GapValidationError


def evidence_plan(candidates: list[Candidate]) -> dict[str, list[dict]]:
    plan = {}
    for c in candidates:
        premises = dict.fromkeys(e for p in c.premises for e in p.evidence_ids)
        rows = []
        for role, ids in (("premise", premises), ("counter", dict.fromkeys(c.counter_evidence_ids))):
            for eid in ids:
                rows.append({"slot": f"{c.candidate_id}-{len(rows)+1}", "role": role, "evidenceId": str(eid)})
        plan[c.candidate_id] = rows
    return plan


def resolve_annotations(raw: dict, candidates: list[Candidate]) -> dict:
    plan = evidence_plan(candidates)
    gaps = []
    errors = []
    for gap in PlannedBriefOutput.model_validate(raw).gaps:
        cid = gap.candidate_id
        if cid not in plan:
            raise GapValidationError("BRIEF_CANDIDATE_COVERAGE_MISMATCH", fatal=True)
        slots = {row["slot"]: row for row in plan[cid]}
        given = {a.slot: a for a in gap.assessments}
        links = []
        if len(given) != len(gap.assessments) or given.keys() != slots.keys():
            errors.append(dict(code="ASSESSMENT_SLOT_MISMATCH", candidateId=cid, fields=["assessments"]))
        else:
            for slot, row in slots.items():
                item = given[slot]
                if (item.relation == "CONTRADICTING") != (row["role"] == "counter"):
                    errors.append(dict(code="ASSESSMENT_ROLE_MISMATCH", candidateId=cid,
                                       fields=["assessments"], slot=slot))
                links.append(dict(evidenceId=row["evidenceId"], relation=item.relation, explanation=item.explanation))
            if not any(link["relation"] == "SUPPORTING" for link in links):
                errors.append(dict(code="SUPPORTING_PREMISE_LINK_REQUIRED", candidateId=cid, fields=["assessments"]))
        allowed = {r["evidenceId"] for r in slots.values()}
        for field, anchors in [("citationAnchors", gap.citation_anchors),
                               ("potentialDirections", [a for d in gap.potential_directions for a in d.citation_anchors])]:
            if any(not set(a.evidence_ids) <= allowed for a in anchors):
                errors.append(dict(code="CITATION_OUTSIDE_CANDIDATE", candidateId=cid, fields=[field]))
        gaps.append({**gap.model_dump(mode="json", by_alias=True, exclude={"assessments"}), "evidenceLinks": links})
    present = {gap["candidateId"] for gap in gaps}
    if len(present) != len(gaps):
        raise GapValidationError("BRIEF_CANDIDATE_COVERAGE_MISMATCH", fatal=True)
    for cid in plan.keys() - present:
        fields = [f.alias for name, f in PlannedBrief.model_fields.items() if name != "candidate_id"]
        errors.append(dict(code="BRIEF_MUST_COVER_RETAINED_CANDIDATES", candidateId=cid, fields=fields))
    if errors:
        raise GapValidationError(errors[0]["code"], details=errors)
    return {"gaps": gaps}


def repair_fields(draft: dict, errors: list[dict]) -> dict[str, list[str]]:
    ids = [g.get("candidateId") for g in draft.get("gaps", []) if isinstance(g, dict)]
    if not all(ids) or len(set(ids)) != len(ids):
        raise GapValidationError("BRIEF_CANDIDATE_COVERAGE_MISMATCH", fatal=True)
    targets = {}
    for error in errors:
        path = error.get("path", [])
        scope = [error["candidateId"]] if "candidateId" in error else ids
        fields = error.get("fields")
        if len(path) >= 3 and path[0] == "gaps" and isinstance(path[1], int) and path[1] < len(ids):
            scope, fields = [ids[path[1]]], [path[2]]
        elif error["code"] == "EVERY_QUESTION_REQUIRES_CRITERION":
            fields = ["refutationCriteria"]
        elif not fields:
            fields = (["potentialDirections"] if error["code"] == "INVALID_QUESTION_INDEX"
                      else ["verificationQuestions", "refutationCriteria"])
        for cid in scope:
            targets.setdefault(cid, set()).update(fields)
    return {cid: sorted(fields) for cid, fields in targets.items()}


def apply_patch(draft: dict, targets: dict, raw: dict) -> dict:
    result = deepcopy(draft)
    by_id = {g["candidateId"]: g for g in result["gaps"]}
    patches = BriefPatchOutput.model_validate(raw).gaps
    if len(patches) != len(targets) or {p.candidate_id for p in patches} != targets.keys():
        raise GapValidationError("REPAIR_CANDIDATE_MISMATCH", fatal=True)
    for patch in patches:
        fields = patch.model_dump(mode="json", by_alias=True, exclude_unset=True, exclude_none=True,
                                  exclude={"candidate_id"})
        if set(fields) != set(targets[patch.candidate_id]):
            raise GapValidationError("REPAIR_FIELD_MISMATCH", fatal=True)
        if patch.candidate_id not in by_id:
            result["gaps"].append({"candidateId": patch.candidate_id, **fields})
        else:
            by_id[patch.candidate_id].update(fields)
    return result
