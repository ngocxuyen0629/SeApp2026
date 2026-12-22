"""Bounded M5 graph; the caller owns published reports and authorization."""
import asyncio
import json
import logging
import time
from uuid import uuid4
from contextlib import suppress
from datetime import datetime, timezone
from typing import Any, Callable, TypedDict

from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from pydantic import ValidationError

from . import nodes as gap_nodes
from .evidence_plan import resolve_annotations
from ..core.config import settings
from ..core.workflow_checkpoint import invoke_workflow
from .schemas import (BriefAnnotationsOutput, Candidate, ComparisonResult, GenerateGapsRequest, GenerateGapsResponse, WorkflowTraceEntry)
from .validation import GapValidationError, assemble_draft, input_warnings, validate_draft

GRAPH_VERSION = "m5-langgraph-v4"
TRACE_MAX_BYTES = 256000
log = logging.getLogger(__name__)


class GapWorkflowState(TypedDict, total=False):
    request: GenerateGapsRequest
    candidates: list[Candidate]
    comparison: ComparisonResult
    draftAnnotations: dict
    result: GenerateGapsResponse
    validationErrors: list[dict]
    repairCount: int
    llmCallCount: int
    trace: list[WorkflowTraceEntry]
    providerAttempts: int
    transientRetries: int


class GapWorkflowFailure(Exception):
    def __init__(self, run_id, error_code: str, trace: list[WorkflowTraceEntry]):
        self.run_id = run_id
        self.error_code = error_code
        self.workflow_trace = trace
        self.status_code = 504 if error_code == "GAP_AI_TIMEOUT" else (503 if error_code in {
            "GAP_ENGINE_NOT_READY", "GAP_ENGINE_BUSY", "GAP_PROVIDER_UNAVAILABLE"} else 502)
        self.message = {"GAP_AI_TIMEOUT": "Gap generation exceeded its time limit.",
                         "GAP_AI_INVALID_OUTPUT": "The AI output did not satisfy the gap contract.",
                        "GAP_ENGINE_NOT_READY": "M5 configuration is incomplete or invalid.",
                        "GAP_ENGINE_BUSY": "M5 has reached its concurrent run limit.",
                        "GAP_PROVIDER_UNAVAILABLE": "The AI provider is temporarily unavailable.",
                        "GAP_PROVIDER_CONFIGURATION_ERROR": "The AI provider rejected its configuration.",
                        "AI_SERVICE_ERROR": "The AI provider could not complete gap generation."}[error_code]
        super().__init__(self.message)

    def body(self):
        return {"runId": str(self.run_id), "errorCode": self.error_code, "message": self.message,
                "graphVersion": GRAPH_VERSION,
                "workflowTrace": [t.model_dump(mode="json", by_alias=True) for t in self.workflow_trace]}


def _error_code(exc):
    if isinstance(exc, (TimeoutError, asyncio.CancelledError)):
        return "GAP_AI_TIMEOUT"
    if isinstance(exc, gap_nodes.NodeFailure):
        return exc.error_code
    if isinstance(exc, (GapValidationError, ValidationError)):
        return "GAP_AI_INVALID_OUTPUT"
    return "AI_SERVICE_ERROR"


def _json(value):
    if hasattr(value, "model_dump"):
        return value.model_dump(mode="json", by_alias=True)
    if isinstance(value, list):
        return [_json(v) for v in value]
    if isinstance(value, dict):
        return {k: _json(v) for k, v in value.items()}
    return value


def _compact(value, key=""):
    if isinstance(value, dict):
        return {k: _compact(v, k) for k, v in value.items()
                if k in {"candidateId", "candidate_id", "action", "sourceCandidateIds", "source_candidate_ids", "reason",
                         "evidenceId", "evidenceIds", "supportingEvidenceIds", "counterEvidenceIds", "secondaryEvidenceIds",
                         "sourcePaperIds", "comparedPaperIds", "candidates", "retainedCandidates", "decisions", "premises",
                         "comparison", "draftAnnotations", "result", "verificationBrief", "provenance", "evidenceLinks", "gaps", "noGapReason", "validationErrors", "code",
                         "missingEvidenceIds", "unexpectedEvidenceIds", "missingContradictingEvidenceIds"}}
    if isinstance(value, list):
        return [_compact(v, key) for v in value]
    if isinstance(value, str):
        return value[:160]
    return value


def _cap_trace(trace):
    def size():
        return len(json.dumps([t.model_dump(mode="json", by_alias=True) for t in trace], ensure_ascii=False).encode("utf-8"))
    if size() <= TRACE_MAX_BYTES:
        return
    for entry in trace:
        if entry.output is not None:
            entry.output = {**_compact(entry.output), "truncated": True}
    if size() > TRACE_MAX_BYTES:
        for entry in trace:
            if entry.output is not None:
                entry.output = {"truncated": True, "references": _compact(entry.output)}
        # shortcut: extremely large reference arrays retain bounded IDs; expand only if trace budgets grow.
        for entry in trace:
            if size() <= TRACE_MAX_BYTES:
                break
            if entry.output is not None:
                refs = json.dumps(entry.output["references"], ensure_ascii=False)
                entry.output = {"truncated": True, "summary": refs[:12000]}


def _record(state, node, started, clock_start, status, output=None, code=None):
    trace = state["trace"]
    attempt = 1 + sum(t.node == node for t in trace)
    trace.append(WorkflowTraceEntry(order=len(trace) + 1, node=node, attempt=attempt, status=status,
                                    started_at=started, completed_at=datetime.now(timezone.utc),
                                    duration_ms=max(0, round((time.monotonic() - clock_start) * 1000)),
                                    output=_json(output), error_code=code))
    _cap_trace(trace)


def _tracked(node, func):
    async def invoke(state, runtime: Runtime[dict[str, Any]]):
        context = runtime.context
        for counter in ("llmCallCount", "providerAttempts", "transientRetries"):
            context[counter] = state.get(counter, 0)
        context["trace"][:] = state["trace"]
        state = {**state, "runtime": context, "trace": context["trace"], "deadline": context["deadline"]}
        if progress := context["progress"]:
            progress(node)
        started = datetime.now(timezone.utc)
        clock_start = time.monotonic()
        attempt = 1 + sum(step.node == node for step in state["trace"])
        try:
            output = await func(state)
            errors = output.get("validationErrors")
            if errors and node == "validate_output":
                log.warning("M5 run=%s stage=%s attempt=%s codes=%s",
                            state["request"].run_id, node, attempt,
                            [error["code"] for error in errors])
            _record(state, node, started, clock_start, "FAILED" if errors else "COMPLETED", output,
                    errors[0]["code"] if errors else None)
            return {**output, "trace": list(state["trace"]), "providerAttempts": context["providerAttempts"],
                    "transientRetries": context["transientRetries"]}
        except (Exception, asyncio.CancelledError) as exc:
            code = _error_code(exc)
            details = None
            if isinstance(exc, GapValidationError):
                code = exc.code
                details = exc.details
            elif isinstance(exc, ValidationError):
                code = "MODEL_OUTPUT_SCHEMA_INVALID"
                details = [{"code": error["type"], "path": list(error["loc"])} for error in exc.errors()]
            elif isinstance(exc, gap_nodes.NodeFailure) and exc.diagnostic_code:
                code = exc.diagnostic_code
            log.warning("M5 run=%s stage=%s attempt=%s code=%s",
                        state["request"].run_id, node, attempt, code)
            _record(state, node, started, clock_start, "FAILED",
                    output={"validationErrors": details} if details else None, code=code)
            raise
    return invoke


def validate_output(state: GapWorkflowState) -> dict:
    try:
        raw = state["draftAnnotations"]
        if gap_nodes.planned_links():
            raw = resolve_annotations(raw, state["comparison"].candidates)
        draft = assemble_draft(state["request"], state["comparison"].candidates,
                               BriefAnnotationsOutput.model_validate(raw))
        result = validate_draft(draft.model_dump(mode="json", by_alias=True), state["request"], state["comparison"].candidates,
                                model=state["runtime"]["model"], prompt_version=state["runtime"]["promptVersion"],
                                graph_version=GRAPH_VERSION)
        return {"result": result, "validationErrors": []}
    except GapValidationError as exc:
        if exc.fatal or state["repairCount"] >= 1:
            raise
        if gap_nodes.planned_links() and exc.candidate_id:
            return {"validationErrors": [{"code": exc.code, "candidateId": exc.candidate_id}]}
        return {"validationErrors": exc.details or [{"code": exc.code}]}
    except ValidationError as exc:
        if state["repairCount"] >= 1:
            raise
        return {"validationErrors": [{"code": e["type"], "path": list(e["loc"])} for e in exc.errors()]}


def _normalize_links(annotations: BriefAnnotationsOutput, errors: list[dict]) -> int:
    """Only prune unrelated links. Never infer a stance or drop a citation or objection."""
    extras = {e["candidateId"]: set(e["unexpectedEvidenceIds"]) for e in errors
              if e["code"] == "EVIDENCE_LINK_PREMISE_COVERAGE_MISMATCH" and e.get("unexpectedEvidenceIds")}
    removed = 0
    for gap in annotations.gaps:
        unexpected = extras.get(gap.candidate_id)
        if not unexpected:
            continue
        anchors = gap.citation_anchors + [a for d in gap.potential_directions for a in d.citation_anchors]
        cited = {str(e) for a in anchors for e in a.evidence_ids}
        keep = [link for link in gap.evidence_links
                if link.relation == "CONTRADICTING" or str(link.evidence_id) not in unexpected - cited]
        if keep:
            removed += len(gap.evidence_links) - len(keep)
            gap.evidence_links = keep
    return removed


async def _validate_node(state):
    output = validate_output(state)
    errors = output["validationErrors"]
    if not settings.m5_normalize_evidence_links or not any(e.get("unexpectedEvidenceIds") for e in errors):
        return output
    annotations = BriefAnnotationsOutput.model_validate(state["draftAnnotations"]).model_copy(deep=True)
    removed = _normalize_links(annotations, errors)
    if not removed:
        return output
    normalized = annotations.model_dump(mode="json", by_alias=True)
    checked = validate_output({**state, "draftAnnotations": normalized})
    return {**checked, "draftAnnotations": normalized, "removedLinks": removed, "initialErrors": errors}


async def _empty_result(state, runtime: Runtime[dict[str, Any]]):
    context = runtime.context
    state = {**state, "trace": list(state["trace"])}
    now = datetime.now(timezone.utc)
    _record(state, "build_verification_brief", now, time.monotonic(), "SKIPPED", {"reason": "No candidates survived comparison."})
    warnings = input_warnings(state["request"])
    return {"trace": state["trace"],
            "result": GenerateGapsResponse(model=context["model"], prompt_version=context["promptVersion"],
                                           graph_version=GRAPH_VERSION, warnings=warnings,
                                           no_gap_reason=state["comparison"].no_gap_reason, workflow_trace=[], gaps=[])}


def _build_graph():
    graph = StateGraph(GapWorkflowState)
    for name, func in [("generate_candidates", gap_nodes.generate_candidates), ("compare_candidates", gap_nodes.compare_candidates),
                       ("build_verification_brief", gap_nodes.build_verification_brief), ("repair_output", gap_nodes.repair_output),
                       ("validate_output", _validate_node)]:
        graph.add_node(name, _tracked(name, func))
    graph.add_node("empty_result", _empty_result)
    graph.add_edge(START, "generate_candidates")
    graph.add_edge("generate_candidates", "compare_candidates")
    graph.add_conditional_edges("compare_candidates", lambda s: "build_verification_brief" if s["comparison"].candidates else "empty_result")
    graph.add_edge("build_verification_brief", "validate_output")
    graph.add_conditional_edges("validate_output", lambda s: "repair_output" if s["validationErrors"] else END)
    graph.add_edge("repair_output", "validate_output")
    graph.add_edge("empty_result", END)
    return graph


async def run_gap_workflow(request: GenerateGapsRequest, progress: Callable[[str], None] | None = None) -> GenerateGapsResponse:
    trace = []
    runtime = {"model": settings.m5_llm_model or settings.llm_model,
               "promptVersion": settings.m5_prompt_version, "graphVersion": GRAPH_VERSION,
               "runId": str(request.run_id), "invocationId": str(uuid4()), "progress": progress,
               "deadline": time.monotonic() + settings.m5_graph_timeout_seconds, "trace": trace}
    initial: GapWorkflowState = {"request": request.model_copy(deep=True), "candidates": [], "draftAnnotations": {},
                                 "validationErrors": [], "repairCount": 0, "llmCallCount": 0,
                                 "trace": []}
    try:
        async with asyncio.timeout(settings.m5_graph_timeout_seconds):
            checkpoint_version = GRAPH_VERSION + ("-planned-links" if gap_nodes.planned_links() else "")
            final = await invoke_workflow(_build_graph(), checkpoint_version, request.model_dump(mode="json", exclude={"run_id"}),
                                          initial, config={"recursion_limit": 12}, context=runtime,
                                          checkpoint_types=(Candidate, ComparisonResult, GenerateGapsResponse, WorkflowTraceEntry),
                                          discard_on_error=lambda error: _error_code(error) == "GAP_AI_INVALID_OUTPUT")
        result = final["result"]
        result.workflow_trace = final["trace"]
        return result
    except Exception as exc:
        _cap_trace(trace)
        raise GapWorkflowFailure(request.run_id, _error_code(exc), trace) from exc
    finally:
        for client in runtime.get("clients", {}).values():
            if not hasattr(client, "close"):
                continue
            # Cleanup must not replace a safe workflow response or extend its deadline.
            with suppress(Exception):
                async with asyncio.timeout(1):
                    await client.close()
