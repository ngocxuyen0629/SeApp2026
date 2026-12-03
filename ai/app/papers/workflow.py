"""Entry points and LangGraph routing for paper discovery."""
import asyncio

from langgraph.graph import END, START, StateGraph
from langsmith import tracing_context

from ..core.config import settings
from . import benchmark_nodes, search_nodes
from .schemas import PaperMetadata, ProfileBenchmarkSuggestion, ProfileSearchRequest
from .search_nodes import discover as discover

_profile_search_graph = (
    StateGraph(search_nodes.ProfileSearchState)
    .add_node('plan_search', search_nodes.plan_search)
    .add_node('retrieve_papers', search_nodes.retrieve_papers)
    .add_edge(START, 'plan_search')
    .add_edge('plan_search', 'retrieve_papers')
    .add_edge('retrieve_papers', END)
    .compile()
)

_benchmark_graph = (
    StateGraph(benchmark_nodes.BenchmarkSuggestionState)
    .add_node('plan_query', benchmark_nodes.plan_query)
    .add_node('find_sources', benchmark_nodes.find_sources)
    .add_node('select_benchmarks', benchmark_nodes.select_benchmarks)
    .add_node('verify_origins', benchmark_nodes.verify_origins)
    .add_edge(START, 'plan_query')
    .add_edge('plan_query', 'find_sources')
    .add_conditional_edges('find_sources', lambda state: bool(state['results']), {True: 'select_benchmarks', False: END})
    .add_conditional_edges('select_benchmarks', lambda state: bool(state['items']), {True: 'verify_origins', False: END})
    .add_edge('verify_origins', END)
    .compile()
)


async def search_profile(request: ProfileSearchRequest) -> list[PaperMetadata]:
    with tracing_context(enabled=False):
        result = await _profile_search_graph.ainvoke({'request': request})
    return result['papers']


def benchmarks_configured() -> bool:
    return bool(settings.tavily_api_key and settings.tavily_api_key.get_secret_value()
                and settings.llm_base_url and settings.llm_api_key and settings.llm_api_key.get_secret_value())


async def suggest_benchmarks(profile: dict[str, str]) -> list[ProfileBenchmarkSuggestion]:
    with tracing_context(enabled=False):
        state = await _benchmark_graph.ainvoke({
            'profile': profile, 'deadline': asyncio.get_running_loop().time() + 85,
        })
    return state.get('items', [])
