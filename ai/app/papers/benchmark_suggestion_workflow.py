"""Wire the M3 profile-based benchmark discovery workflow."""
import asyncio

from langgraph.graph import END, START, StateGraph
from langsmith import tracing_context

from ..core.config import settings
from . import benchmark_nodes
from .benchmark_suggestion_schemas import ProfileBenchmarkSuggestion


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


def benchmarks_configured() -> bool:
    return bool(settings.tavily_api_key and settings.tavily_api_key.get_secret_value()
                and settings.llm_base_url and settings.llm_api_key and settings.llm_api_key.get_secret_value())


async def suggest_benchmarks(profile: dict[str, str]) -> list[ProfileBenchmarkSuggestion]:
    with tracing_context(enabled=False):
        state = await _benchmark_graph.ainvoke({
            'profile': profile, 'deadline': asyncio.get_running_loop().time() + 85,
        })
    return state.get('items', [])
