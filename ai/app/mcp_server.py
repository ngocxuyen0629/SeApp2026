"""Local Scholia tools. Run from ai/ with python -m app.mcp_server."""
from datetime import date
from typing import Annotated, Literal

import httpx
from mcp.server.fastmcp import FastMCP
from mcp.server.fastmcp.exceptions import ToolError
from pydantic import Field

from .analysis.key_findings import KeyFindingsRequest, KeyFindingsResponse, write_key_findings
from .analysis.schemas import AnalyzeRequest, AnalyzeResponse
from .analysis.workflow import analyze_paper
from .core.config import settings
from .directions.schemas import VerifyGapRequest, VerifyGapResponse
from .directions.service import verify_gap
from .gaps.runtime import GapRunLimiter, configuration_issues
from .gaps.schemas import GenerateGapsRequest, GenerateGapsResponse
from .gaps.workflow import run_gap_workflow
from .papers import services, workflow
from .papers.openalex_client import OpenAlexClient
from .papers.schemas import (
    PaperMetadata, ProfileBenchmarkRequest, ProfileBenchmarkSuggestion, ProfileSearchRequest, SearchExecution,
)
from .papers.semantic_scholar_client import SemanticScholarClient

server = FastMCP("Scholia")
gap_limiter = GapRunLimiter(settings.m5_max_concurrent_runs)
Provider = Literal["openalex", "semantic-scholar"]
Query = Annotated[str, Field(min_length=1, max_length=8000, pattern=r"\S")]
clients = {"openalex": OpenAlexClient(), "semantic-scholar": SemanticScholarClient()}


def paper_summary(paper: PaperMetadata) -> dict:
    return paper.model_dump(exclude={"metadata_json"}, exclude_none=True)


@server.tool()
async def search_papers(
    query: Query,
    provider: Provider = "openalex",
    limit: Annotated[int, Field(ge=1, le=20)] = 5,
    page: Annotated[int, Field(ge=1)] = 1,
    from_publication_date: date | None = None,
    newest: bool = False,
    most_cited: bool = False,
    min_citations: Annotated[int, Field(ge=0)] | None = None,
) -> list[dict]:
    """Search academic papers. Use most_cited to sort by citations or newest to sort by date."""
    if newest and most_cited:
        raise ToolError("Choose one sort order: newest or most_cited.")
    try:
        papers = await clients[provider].search(
            query, limit, page, from_publication_date=from_publication_date,
            newest=newest, most_cited=most_cited, min_citations=min_citations,
        )
    except httpx.HTTPError as exc:
        raise ToolError(f"{provider} search unavailable.") from exc
    return [paper_summary(paper) for paper in papers]


@server.tool()
async def get_paper(provider: Provider, external_id: Query) -> dict:
    """Fetch a paper by its provider and external_id from search results."""
    try:
        paper = await clients[provider].get(external_id)
    except httpx.HTTPError as exc:
        raise ToolError(f"{provider} lookup unavailable.") from exc
    if paper is None:
        raise ToolError("Paper not found. Check the provider and external_id.")
    return paper_summary(paper)


@server.tool()
async def citation_graph(
    openalex_id: Annotated[str, Field(pattern=r"^W[0-9]{1,22}$")],
    similarity: bool = False,
) -> dict:
    """Find references and citations for an OpenAlex work, or related works by similarity."""
    client = clients["openalex"]
    if similarity:
        return await client.similarity_neighborhood(openalex_id, None, None)
    return await client.citation_neighborhood(openalex_id, None, None)


@server.tool()
async def search_web(query: Annotated[str, Field(min_length=1, max_length=380, pattern=r"\S")]) -> list[dict]:
    """Find web sources with Tavily. Returns titles, URLs and excerpts."""
    return await services.search(query)


@server.tool()
async def search_profile(request: ProfileSearchRequest) -> list[dict]:
    """Search and rank papers for a research profile using Scholia's discovery workflow."""
    papers = await workflow.search_profile(request)
    if isinstance(papers, SearchExecution):
        raise ToolError("Profile search failed. Check the scholarly search providers.")
    return [paper_summary(paper) for paper in papers]


@server.tool()
async def suggest_benchmarks(request: ProfileBenchmarkRequest) -> list[ProfileBenchmarkSuggestion]:
    """Find evidence-backed benchmarks for a confirmed research problem."""
    profile = request.confirmed_profile()
    if profile is None:
        raise ToolError("A confirmed research problem is required.")
    if not workflow.benchmarks_configured():
        raise ToolError("Benchmark search requires Tavily and LLM configuration.")
    return await workflow.suggest_benchmarks(profile, request.search_query)


@server.tool()
async def analyze(request: AnalyzeRequest) -> AnalyzeResponse:
    """Analyze one paper and return the structured findings and evidence."""
    return await analyze_paper(request)


@server.tool()
async def key_findings(request: KeyFindingsRequest) -> KeyFindingsResponse:
    """Write cited key findings from a paper comparison."""
    return await write_key_findings(request)


@server.tool()
async def generate_gaps(request: GenerateGapsRequest) -> GenerateGapsResponse:
    """Generate research gap candidates from a comparison snapshot."""
    if configuration_issues():
        raise ToolError("The gap workflow is not configured.")
    async with gap_limiter.admit():
        return await run_gap_workflow(request)


@server.tool()
async def verify(request: VerifyGapRequest) -> VerifyGapResponse:
    """Search for counter-evidence, verify one research gap and suggest directions."""
    return await verify_gap(request)


if __name__ == "__main__":
    server.run(transport="stdio")
