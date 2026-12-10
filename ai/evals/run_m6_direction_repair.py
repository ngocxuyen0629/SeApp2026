"""Run the real M6 citation repair model against a frozen mixed-quality response."""

import argparse
import asyncio
import json
import re
from pathlib import Path
from time import monotonic

from langchain_core.messages import AIMessage

from app.core.config import settings
from app.core.llm.factory import create_chat_model
from app.directions.schemas import DirectionItem, GapEvidenceInput, GapInput, VerifyGapRequest
from app.directions.service import verify_gap


CASE = "M6-DIR-REPAIR-001"
FINDING = "Study A measured recall immediately after the lesson."
VALID = {
    "title": "Repeat the immediate recall test",
    "research_question": "Can the immediate recall test be replicated in another class?",
    "method": "Use the same recall task with a new class.",
    "rationale": FINDING,
    "citation_anchors": [{"text": FINDING, "evidence_ids": ["E1"]}],
}
FAILED = {
    "title": "Measure recall after one week",
    "research_question": "How much of the lesson do students recall after one week?",
    "method": "Administer the recall task one week after the lesson.",
    "rationale": FINDING,
    "citation_anchors": [
        {"text": FINDING, "evidence_ids": ["E99"]},
        {"text": "A sentence not present in the proposal.", "evidence_ids": ["E1"]},
    ],
}


class FrozenSearch:
    async def search(self, *args, **kwargs):
        return []


async def evaluate():
    calls = []

    class EvalModel:
        def __init__(self, options):
            self.options = options

        def bind_tools(self, tools, tool_choice):
            self.tools = tools
            self.tool_choice = tool_choice
            return self

        async def ainvoke(self, messages):
            name = self.tool_choice["function"]["name"]
            if name == "plan_verification_queries":
                args = {"queries": [{"query": "classroom recall delay"}]}
            elif name == "propose_research_directions" and not calls:
                calls.append(("generate", messages))
                args = {"directions": [FAILED, VALID]}
            elif name == "propose_research_directions":
                calls.append(("repair", messages))
                model = create_chat_model(model=settings.m6_llm_model, **self.options)
                return await model.bind_tools(self.tools, tool_choice=self.tool_choice).ainvoke(messages)
            else:
                raise AssertionError(f"Unexpected M6 tool in {CASE}: {name}")
            return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": name}])

    request = VerifyGapRequest(
        gap=GapInput(title="Delayed recall after a lesson", description="Study whether recall persists after a week."),
        gap_evidence=[
            GapEvidenceInput(evidence_id="eval-recall", text=FINDING),
            GapEvidenceInput(evidence_id="eval-distractor", text="The appendix lists the classroom printer model."),
        ],
    )
    started = monotonic()
    result = await verify_gap(request, model_factory=lambda **options: EvalModel(options), searcher=FrozenSearch())
    elapsed = round(monotonic() - started, 2)
    repair_prompts = [messages for name, messages in calls if name == "repair"]
    prompt = repair_prompts[0][-1].content if repair_prompts else ""
    repaired = next((direction for direction in result.directions if direction.title == FAILED["title"]), None)
    checks = {
        "repair_once": len(repair_prompts) == 1,
        "same_system_prompt": bool(repair_prompts and repair_prompts[0][0].content == calls[0][1][0].content),
        "targeted_feedback": all(part in prompt for part in (
            FAILED["title"], f"['E99'] contains no allowed excerpt ID for text {FINDING!r}", "occurs 0 times",
        )) and VALID["title"] not in prompt,
        "valid_unchanged": DirectionItem.model_validate(VALID) in result.directions,
        "original_order": [direction.title for direction in result.directions] == [FAILED["title"], VALID["title"]],
        "repaired_with_expected_source": bool(
            repaired and repaired.research_question == FAILED["research_question"] and repaired.citation_anchors
            and all(a.evidence_ids == ["E1"] for a in repaired.citation_anchors)
            and any(re.search(r"\bimmediat\w*", a.text, re.I) for a in repaired.citation_anchors)
        ),
    }
    return {"passed": all(checks.values()), "checks": checks, "seconds": elapsed,
            "directions": [d.model_dump() for d in result.directions], "limitations": result.known_limitations}


async def run(repeat):
    return [await evaluate() for _ in range(repeat)]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--repeat", type=int, default=1)
    args = parser.parse_args()
    if args.repeat < 1:
        parser.error("--repeat must be at least 1")
    results = asyncio.run(run(args.repeat))
    passed = sum(result["passed"] for result in results)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps({"case": CASE, "model": settings.m6_llm_model, "passed": passed,
                                       "runs": results}, indent=2) + "\n", encoding="utf-8")
    for index, result in enumerate(results, 1):
        print(f'{CASE} run {index}: {result["seconds"]}s; {result["checks"]}')
    print(f"{passed}/{len(results)} passed")
    raise SystemExit(0 if passed == len(results) else 1)
