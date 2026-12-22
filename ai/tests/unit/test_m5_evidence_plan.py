import asyncio
from copy import deepcopy
import json

import pytest
from langchain_core.messages import AIMessage

from app.core.config import Settings, settings
from app.gaps import nodes
from app.gaps.evidence_plan import apply_patch, evidence_plan, repair_fields, resolve_annotations
from app.gaps.schemas import Candidate
from app.gaps.validation import GapValidationError
from app.gaps.workflow import run_gap_workflow
from evals import m5_evidence_link_repair as sample


def test_terra_with_planned_links_is_the_default(monkeypatch):
    for key in ("M5_LLM_MODEL", "M5_BRIEF_LLM_MODEL", "M5_REPAIR_LLM_MODEL",
                "M5_EXTENDED_PROMPT_PREFIX", "M5_CONSTRAIN_EVIDENCE_LINKS"):
        monkeypatch.delenv(key, raising=False)
    defaults = Settings(_env_file=None)
    monkeypatch.setattr(nodes, "settings", defaults)
    assert nodes.planned_links()
    assert defaults.m5_llm_model == "cx/gpt-6.1-terra"
    assert not defaults.m5_brief_llm_model and not defaults.m5_repair_llm_model


def planned_fixture():
    req, outputs = sample.fixture(link_error="unexpected")
    gap = outputs["build_verification_brief"]["gaps"][0]
    links = gap.pop("evidenceLinks")
    gap["assessments"] = [
        dict(slot="k1-2", relation="CONTEXTUAL", explanation=links[2]["explanation"]),
        dict(slot="k1-1", relation="SUPPORTING", explanation=links[0]["explanation"]),
    ]
    return req, outputs


@pytest.mark.parametrize("defect", [None, "wrong_slot", "missing", "citation", "duplicate"])
def test_planned_brief_binds_sources_and_repairs_only_invalid_fields(monkeypatch, defect):
    request, outputs = planned_fixture()
    original = deepcopy(outputs["build_verification_brief"]["gaps"][0])
    gap = outputs["build_verification_brief"]["gaps"][0]
    field = "assessments"
    if defect == "wrong_slot":
        gap["assessments"][0]["slot"] = "k2-1"
    elif defect == "missing":
        gap["assessments"].pop()
    elif defect == "duplicate":
        gap["assessments"].append(gap["assessments"][0])
    elif defect == "citation":
        field = "citationAnchors"
        gap[field] = [{"text": sample.CLAIM, "evidenceIds": [sample.UNRELATED]}]
    calls = []

    async def invoke(runtime, deadline, node, kwargs):
        calls.append(kwargs)
        if node == "repair_output":
            payload = json.loads(kwargs["messages"][-1]["content"])
            assert payload["repairFields"] == {"k1": [field]}
            args = {"gaps": [{"candidateId": "k1", field: original.get(field, [])}]}
        else:
            args = outputs[node]
        return AIMessage(content="", tool_calls=[{"name": node, "args": args, "id": node}])

    monkeypatch.setattr(settings, "m5_extended_prompt_prefix", True)
    monkeypatch.setattr(settings, "m5_constrain_evidence_links", True)
    monkeypatch.setattr(nodes, "_get_client", lambda: object())
    monkeypatch.setattr(nodes, "provider_call", invoke)
    result = asyncio.run(run_gap_workflow(request))
    assert len(calls) == (4 if defect else 3)
    for left, right in zip(calls, calls[1:]):
        assert left["tools"] == right["tools"]
        assert left["messages"] == right["messages"][:-1]
    plan = json.loads(calls[2]["messages"][-1]["content"])["evidencePlan"]
    assert [r["evidenceId"] for r in plan["k1"]] == ["E1", "E2"]
    assert {str(l.evidence_id): l.relation for l in result.gaps[0].evidence_links} == sample.EXPECTED_LINKS
    assert result.gaps[0].reasoning_summary == original["reasoningSummary"]


def test_repeated_premise_and_opposing_role_keep_separate_assessments():
    _, outputs = planned_fixture()
    c = Candidate(**outputs["generate_candidates"]["candidates"][0], candidateId="k1",
                  counterEvidenceIds=[sample.CONTEXT])
    c.premises.append(c.premises[0])
    assert len(evidence_plan([c])["k1"]) == 3
    raw = outputs["build_verification_brief"]
    entry = dict(slot="k1-3", relation="CONTEXTUAL", explanation="Opposes the claim.")
    raw["gaps"][0]["assessments"].append(entry)
    with pytest.raises(GapValidationError, match="ASSESSMENT_ROLE_MISMATCH"):
        resolve_annotations(raw, [c])
    entry["relation"] = "CONTRADICTING"
    links = resolve_annotations(raw, [c])["gaps"][0]["evidenceLinks"]
    assert [l["relation"] for l in links] == ["SUPPORTING", "CONTEXTUAL", "CONTRADICTING"]


@pytest.mark.parametrize("extra", [{"reasoningSummary": "Changed"}, {"candidateId": "k2"}])
def test_patch_cannot_overwrite_another_field_or_gap(extra):
    _, outputs = planned_fixture()
    draft = outputs["build_verification_brief"]
    before = deepcopy(draft)
    with pytest.raises(GapValidationError):
        apply_patch(draft, {"k1": ["citationAnchors"]},
                    {"gaps": [{"candidateId": "k1", "citationAnchors": [], **extra}]})
    assert draft == before


def test_missing_gap_and_local_criterion_repair_preserve_the_other_gap():
    _, outputs = planned_fixture()
    draft = outputs["build_verification_brief"]
    candidate = outputs["generate_candidates"]["candidates"][0]
    candidates = [Candidate(**candidate, candidateId=cid) for cid in ("k1", "k2")]
    with pytest.raises(GapValidationError) as error:
        resolve_annotations(draft, candidates)
    targets = repair_fields(draft, error.value.details)
    assert set(targets) == {"k2"}
    second = deepcopy(draft["gaps"][0])
    second.update(candidateId="k2", unresolvedIssues=[], citationAnchors=[])
    for a in second["assessments"]:
        a["slot"] = a["slot"].replace("k1", "k2")
    fixed = apply_patch(draft, targets, {"gaps": [second]})
    assert fixed["gaps"][0] == draft["gaps"][0]
    assert len(resolve_annotations(fixed, candidates)["gaps"]) == 2
    errors = [{"code": "EVERY_QUESTION_REQUIRES_CRITERION", "candidateId": "k2"}]
    assert repair_fields(fixed, errors) == {"k2": ["refutationCriteria"]}
