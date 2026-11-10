"""Offline-only entry point: real M6 HTTP/graph with synthetic external providers.
Never imported by the production entry point. All output is labelled as a fixture.
"""
from types import SimpleNamespace
from app.main import app
from app.api import verification
from app.directions.service import verify_gap
from app.papers.models import PaperMetadata

QUOTE = "Synthetic fixture: screening can be automated."
class Model:
    def bind_tools(self, tools, tool_choice):
        self.tool = tools[0]["function"]["name"]
        return self
    async def ainvoke(self, messages):
        responses = {
            "plan_verification_queries": {"queries": [{"query": "synthetic M6 smoke fixture"}]},
            "classify_paper_for_gap": {"stance": "CONTRADICTING", "claim": QUOTE, "quote": QUOTE, "confidence": .9},
            "synthesize_verification": {"verdict": "CONTRADICTED", "reasoning_summary": "SYNTHETIC OFFLINE FIXTURE",
                "insufficient_evidence": False, "known_limitations": ["Synthetic test data; not research evidence"]},
            "propose_research_directions": {"directions": [{"title": "Synthetic benchmark", "research_question": "Synthetic question?",
                "novelty": {"value": 2}, "feasibility": {"value": 3}, "impact": {"value": 4}}]},
        }
        return SimpleNamespace(tool_calls=[{"args": responses[self.tool]}])
class Search:
    async def search(self, *args, **kwargs):
        return [PaperMetadata(source_provider="synthetic", external_id="m6-fixture-1", title="SYNTHETIC M6 fixture",
                              abstract_text=QUOTE, publication_year=2026)]
async def offline(req):
    return await verify_gap(req, model_factory=lambda **kw: Model(), searcher=Search())
verification.verify_gap = offline
