"""Gap verification pipeline (M6) as a finite LangGraph.

Nodes: plan → search → classify → synthesize → directions. When the synthesis
says the evidence is insufficient on its own, the graph goes back to `plan`
once for a second, differently-targeted search round (MAX_SEARCH_ROUNDS).
Java owns persistence; this graph is stateless across calls. Every expensive
step is injectable so tests can run fully offline with fakes.
"""
import asyncio
import re
from typing import TypedDict

from fastapi import HTTPException
from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.graph import END, START, StateGraph

from ..core.config import settings
from ..core.llm.factory import create_chat_model
from ..core.llm.structured import tool_arguments
from ..papers.models import PaperMetadata
from ..papers.openalex import OpenAlexClient
from .prompts import (
    GAP_VERIFY_SYSTEM,
    classification_prompt,
    directions_prompt,
    query_prompt,
    synthesis_prompt,
)
from .schemas import (
    DirectionItem,
    FoundPaper,
    QueryItem,
    ScoreItem,
    VERDICTS,
    VerifyGapRequest,
    VerifyGapResponse,
)


MAX_SEARCH_ROUNDS = 2  # one deliberate second round when evidence stays thin

SCORE_SCHEMA = {"type": "object", "properties": {"value": {"type": "integer"}, "rationale": {"type": "string"}},
                "required": ["value"]}


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip().lower()


def _key(paper: PaperMetadata) -> str:
    return _norm(paper.doi or "") if paper.doi else _norm(paper.title or "")


def _dedupe(papers: list[PaperMetadata]) -> list[PaperMetadata]:
    seen: set[str] = set()
    out = []
    for p in papers:
        key = _key(p)
        if not key or key in seen:
            continue
        seen.add(key)
        out.append(p)
    return out


async def _tool_call(model_factory, name: str, schema: dict, prompt: str) -> dict:
    tool = {
        "type": "function",
        "function": {"name": name, "description": name.replace("_", " "), "parameters": schema},
    }
    try:
        model = model_factory(max_tokens=settings.llm_max_tokens).bind_tools(
            [tool], tool_choice={"type": "function", "function": {"name": name}}
        )
        message = await model.ainvoke([SystemMessage(content=GAP_VERIFY_SYSTEM), HumanMessage(content=prompt)])
    except ValueError as error:
        raise HTTPException(503, str(error)) from error
    except Exception as error:
        raise HTTPException(502, f"LLM gateway error: {error}") from error
    args = tool_arguments(message, name)
    if args is None:
        raise HTTPException(502, "LLM không trả về kết quả có cấu trúc")
    return args


def _schema(properties: dict, required: list[str]) -> dict:
    return {"type": "object", "properties": properties, "required": required}


def _gap_score(v) -> ScoreItem:
    v = v or {}
    return ScoreItem(value=max(1, min(5, int(v.get("value") or 3))), rationale=str(v.get("rationale") or ""))


async def _generate_queries(model_factory, req: VerifyGapRequest) -> list[QueryItem]:
    evidence = "\n".join(f"- {e.text}" for e in req.gap_evidence)
    prompt = query_prompt(
        f"{req.gap.title}\n{req.gap.description}", evidence, req.profile_summary, req.max_queries
    )
    schema = _schema(
        {"queries": {"type": "array", "items": {"type": "object", "properties": {
            "query": {"type": "string"}, "purpose": {"type": "string"}}, "required": ["query"]}}},
        ["queries"],
    )
    raw = await _tool_call(model_factory, "plan_verification_queries", schema, prompt)
    items = [QueryItem(query=q.get("query", ""), purpose=q.get("purpose", ""))
             for q in raw.get("queries", []) if (q.get("query") or "").strip()]
    return items[: req.max_queries]


async def _classify(model_factory, req: VerifyGapRequest, paper: PaperMetadata) -> FoundPaper:
    abstract = (paper.abstract_text or "").strip()
    meta = f"Title: {paper.title}\nYear: {paper.publication_year} Venue: {paper.venue}"
    prompt = classification_prompt(f"{req.gap.title}\n{req.gap.description}", f"{meta}\n\nAbstract:\n{abstract or '(none)'}")
    schema = _schema(
        {"stance": {"type": "string", "enum": list(("SUPPORTING", "CONTRADICTING", "CONTEXTUAL"))},
         "claim": {"type": "string"},
         "quote": {"type": ["string", "null"]},
         "confidence": {"type": "number"}},
        ["stance", "claim", "confidence"],
    )
    raw = await _tool_call(model_factory, "classify_paper_for_gap", schema, prompt)
    # Only verbatim abstract quotes are kept: fabricated evidence never reaches the report.
    haystack = _norm(f"{paper.title}. {abstract}")
    quote = raw.get("quote")
    quote = quote if quote and _norm(quote) in haystack else None
    stance = raw.get("stance") if raw.get("stance") in ("SUPPORTING", "CONTRADICTING", "CONTEXTUAL") else "CONTEXTUAL"
    confidence = raw.get("confidence") or 0
    if not abstract:  # metadata-only records decide nothing
        stance, confidence = "CONTEXTUAL", 0
    return FoundPaper(
        provider=paper.source_provider, external_id=paper.external_id, title=paper.title or "",
        year=paper.publication_year, venue=paper.venue, doi=paper.doi, url=paper.source_url,
        stance=stance, claim=str(raw.get("claim") or ""), quote=quote,
        confidence=max(0.0, min(1.0, float(confidence))),
    )


async def _synthesize(model_factory, req: VerifyGapRequest, papers: list[FoundPaper]) -> dict:
    items = "\n".join(
        f"- [{p.stance}] {p.title} ({p.year or '?'}): {p.claim} "
        f"({p.quote or 'no verbatim quote'})" for p in papers
    )
    schema = _schema({
        "verdict": {"type": "string", "enum": list(VERDICTS)},
        "reasoning_summary": {"type": "string"},
        "insufficient_evidence": {"type": "boolean"},
        "novelty": SCORE_SCHEMA,
        "feasibility": SCORE_SCHEMA,
        "impact": SCORE_SCHEMA,
        "known_limitations": {"type": "array", "items": {"type": "string"}},
    }, ["verdict", "reasoning_summary"])
    prompt = synthesis_prompt(f"{req.gap.title}\n{req.gap.description}", items)
    raw = await _tool_call(model_factory, "synthesize_verification", schema, prompt)
    raw.setdefault("known_limitations", [])
    return raw


async def _directions(model_factory, req: VerifyGapRequest, verdict: str, reasoning: str) -> list[DirectionItem]:
    direction = {"type": "object", "properties": {
        "title": {"type": "string"}, "research_question": {"type": "string"}, "rationale": {"type": "string"},
        "method": {"type": "string"}, "resources": {"type": "array", "items": {"type": "string"}},
        "contribution": {"type": "string"}, "uncertainties": {"type": "array", "items": {"type": "string"}},
        "novelty": SCORE_SCHEMA, "feasibility": SCORE_SCHEMA, "impact": SCORE_SCHEMA},
        "required": ["title", "research_question", "novelty", "feasibility", "impact"]}
    schema = _schema({"directions": {"type": "array", "items": direction}}, ["directions"])
    raw = await _tool_call(
        model_factory, "propose_research_directions", schema,
        directions_prompt(f"{req.gap.title}\n{req.gap.description}", verdict, reasoning),
    )
    out = []
    for d in raw.get("directions", [])[:3]:
        out.append(DirectionItem(
            title=d.get("title", ""), research_question=d.get("research_question", ""),
            rationale=d.get("rationale", ""), method=d.get("method", ""),
            resources=[r for r in d.get("resources", []) if r], contribution=d.get("contribution", ""),
            uncertainties=[u for u in d.get("uncertainties", []) if u],
            novelty=_gap_score(d.get("novelty")), feasibility=_gap_score(d.get("feasibility")),
            impact=_gap_score(d.get("impact")),
        ))
    return out


class GraphState(TypedDict, total=False):
    req: VerifyGapRequest
    queries: list[QueryItem]        # every query generated, across rounds
    round_queries: list[QueryItem]  # the ones to search in the current round
    matches: list[tuple]            # (key, query, paper)
    match_keys: set
    classified: dict                # match key -> FoundPaper
    rounds: int
    synthesis: dict
    verdict: str
    reasoning: str
    insufficient: bool              # drives the response (hardened)
    needs_more_search: bool         # the model itself called the evidence thin
    direction_list: list


class VerificationEngine:
    """Nodes of the verification graph; state keys are overwritten between steps."""

    def __init__(self, model_factory, searcher):
        self.model_factory = model_factory
        self.searcher = searcher

    async def plan(self, state: GraphState) -> dict:
        queries = await _generate_queries(self.model_factory, state["req"])
        return {"queries": state.get("queries", []) + queries, "round_queries": queries,
                "rounds": state.get("rounds", 0) + 1}

    async def search(self, state: GraphState) -> dict:
        req, matches, seen = state["req"], state.get("matches", []), state.get("match_keys", set())
        new = []
        for q in state.get("round_queries", []):
            try:
                for paper in _dedupe(await self.searcher.search(q.query, per_page=6)):
                    key = _key(paper)
                    if not key or key in seen:
                        continue
                    if len(matches) + len(new) >= req.max_papers:
                        break
                    seen.add(key)
                    new.append((key, q, paper))
            except Exception as error:  # one failing query must not kill the run
                q.purpose = q.purpose or f"search failed: {error}"
        return {"matches": matches + new, "match_keys": seen}

    async def classify(self, state: GraphState) -> dict:
        req = state["req"]
        cmap = state.get("classified", {})
        todo = [m for m in state.get("matches", []) if m[0] not in cmap]
        # classification calls are independent; fire them concurrently
        results = await asyncio.gather(
            *[_classify(self.model_factory, req, paper) for _, _, paper in todo],
            return_exceptions=True)
        for (key, _, _), result in zip(todo, results):
            if isinstance(result, FoundPaper):
                cmap[key] = result
        return {"classified": cmap}

    def skip_to_end(self, state: GraphState):
        # nothing found at all: no verdict is possible, whatever the round was
        return END if not state.get("matches") else "synthesize"

    async def synthesize(self, state: GraphState) -> dict:
        req = state["req"]
        papers = self.ordered_papers(state)
        raw = await _synthesize(self.model_factory, req, papers)
        verdict = raw.get("verdict") if raw.get("verdict") in VERDICTS else "NEEDS_REVIEW"
        insufficient = bool(raw.get("insufficient_evidence")) or not any(
            p.stance in ("SUPPORTING", "CONTRADICTING") for p in papers)
        if insufficient and verdict == "EVIDENCE_SUPPORTED":
            verdict = "NEEDS_REVIEW"
        return {"synthesis": raw, "verdict": verdict, "insufficient": insufficient,
                "needs_more_search": bool(raw.get("insufficient_evidence")),
                "reasoning": str(raw.get("reasoning_summary") or "")}

    def route_after_synthesize(self, state: GraphState):
        if state.get("needs_more_search") and state.get("rounds", 0) < MAX_SEARCH_ROUNDS:
            return "plan"  # fresh queries for a second, differently-targeted round
        return "directions"

    async def directions(self, state: GraphState) -> dict:
        dirs = await _directions(
            self.model_factory, state["req"], state.get("verdict", "NEEDS_REVIEW"), state.get("reasoning", ""))
        return {"direction_list": dirs}

    def ordered_papers(self, state: GraphState) -> list[FoundPaper]:
        cmap = state.get("classified", {})
        return [cmap[key] for key, _, _ in state.get("matches", []) if key in cmap]

    def build_graph(self):
        graph = StateGraph(GraphState)
        graph.add_node("plan", self.plan)
        graph.add_node("search", self.search)
        graph.add_node("classify", self.classify)
        graph.add_node("synthesize", self.synthesize)
        graph.add_node("directions", self.directions)
        graph.add_edge(START, "plan")
        graph.add_edge("plan", "search")
        graph.add_edge("search", "classify")
        graph.add_conditional_edges("classify", self.skip_to_end)
        graph.add_conditional_edges("synthesize", self.route_after_synthesize)
        graph.add_edge("directions", END)
        return graph.compile()


async def verify_gap(
    req: VerifyGapRequest,
    *,
    model_factory=None,
    searcher=None,
) -> VerifyGapResponse:
    model_factory = model_factory or (lambda **kw: create_chat_model(**kw))
    engine = VerificationEngine(model_factory, searcher or OpenAlexClient())
    try:
        state = await asyncio.wait_for(engine.build_graph().ainvoke({"req": req}),
                                       settings.verification_timeout_seconds)
    except asyncio.TimeoutError as error:
        raise HTTPException(504, "Kiểm chứng gap quá thời gian, vui lòng thử lại") from error

    queries = state.get("queries", [])
    papers = engine.ordered_papers(state)
    if not papers:
        return VerifyGapResponse(
            queries=queries, verdict="NEEDS_REVIEW", insufficient_evidence=True,
            reasoning_summary="No papers were found for the verification queries, so the gap stays unverified.",
            known_limitations=["No counter-evidence search results"],
            iterations=state.get("rounds", 1), stop_reason="NO_SEARCH_RESULTS",
        )

    raw = state.get("synthesis", {})
    return VerifyGapResponse(
        queries=queries,
        papers=papers,
        verdict=state.get("verdict", "NEEDS_REVIEW"),
        reasoning_summary=state.get("reasoning", ""),
        known_limitations=[s for s in raw.get("known_limitations", []) if s],
        insufficient_evidence=state.get("insufficient", True),
        novelty=_gap_score(raw.get("novelty")),
        feasibility=_gap_score(raw.get("feasibility")),
        impact=_gap_score(raw.get("impact")),
        directions=state.get("direction_list", []),
        iterations=state.get("rounds", 1),
        stop_reason="COMPLETED",
    )
