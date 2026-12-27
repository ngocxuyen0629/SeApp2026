"""Entry points and LangGraph routing for paper discovery."""
import asyncio

from langgraph.graph import END, START, StateGraph
from langsmith import tracing_context

from ..core.config import settings
from ..core.workflow_checkpoint import invoke_workflow
from . import benchmark_nodes, search_nodes
from .schemas import PaperMetadata, ProfileBenchmarkSuggestion, ProfileSearchRequest, QueryAttempt, SearchExecution

_profile_search_graph = (
    StateGraph(search_nodes.ProfileSearchState)
    .add_node('plan_search', search_nodes.plan_search)
    .add_node('retrieve_papers', search_nodes.retrieve_papers)
    .add_edge(START, 'plan_search')
    .add_edge('plan_search', 'retrieve_papers')
    .add_edge('retrieve_papers', END)
)

_benchmark_graph = (
    StateGraph(benchmark_nodes.BenchmarkSuggestionState)
    .add_node('prepare_query', benchmark_nodes.prepare_query)
    .add_node('plan_query', benchmark_nodes.plan_query)
    .add_node('find_sources', benchmark_nodes.find_sources)
    .add_node('select_benchmarks', benchmark_nodes.select_benchmarks)
    .add_node('verify_origins', benchmark_nodes.verify_origins)
    .add_edge(START, 'prepare_query')
    .add_conditional_edges('prepare_query', lambda state: bool(state['query']),
                           {True: 'find_sources', False: 'plan_query'})
    .add_edge('plan_query', 'find_sources')
    .add_conditional_edges('find_sources',
                           lambda state: 'select' if state['results'] else 'end' if state['planned'] else 'retry',
                           {'select': 'select_benchmarks', 'retry': 'plan_query', 'end': END})
    .add_conditional_edges('select_benchmarks',
                           lambda state: 'verify' if state['items'] else 'end' if state['planned'] else 'retry',
                           {'verify': 'verify_origins', 'retry': 'plan_query', 'end': END})
    .add_edge('verify_origins', END)
)


async def search_profile(request: ProfileSearchRequest, *, include_attempts: bool = False):
    try:
        with tracing_context(enabled=False):
            result = await invoke_workflow(
                _profile_search_graph, "m3-search-v3" if include_attempts else "m3-search-v3-papers",
                request, {"request": request, "include_attempts": include_attempts},
                checkpoint_types=(PaperMetadata, QueryAttempt),
            )
    except search_nodes.SearchesFailed as exc:
        # Leave retrieval unfinished in the checkpoint so an explicit retry contacts the sources again.
        return SearchExecution(papers=[], attempts=exc.attempts, failed=True)
    if include_attempts:
        return SearchExecution(papers=result['papers'], attempts=result['attempts'])
    return result['papers']


def benchmarks_configured() -> bool:
    return bool(settings.tavily_api_key and settings.tavily_api_key.get_secret_value()
                and settings.llm_base_url and settings.llm_api_key and settings.llm_api_key.get_secret_value())


async def suggest_benchmarks(profile: dict[str, str], search_query: str | None = None) -> list[ProfileBenchmarkSuggestion]:
    initial = {"profile": profile, "search_query": search_query}
    with tracing_context(enabled=False):
        version = f"m3-benchmarks-v7-{settings.m3_benchmark_title_model}-{settings.m3_benchmark_origin_model}"
        state = await invoke_workflow(_benchmark_graph, version, initial, initial,
                                      context=asyncio.get_running_loop().time() + 85,
                                      checkpoint_types=(ProfileBenchmarkSuggestion,))
    return state.get('items', [])
