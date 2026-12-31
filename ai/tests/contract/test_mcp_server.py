"""Exercise the agent-facing contract through an in-process MCP client."""
import asyncio
from unittest.mock import AsyncMock

from mcp.shared.memory import create_connected_server_and_client_session

from app import mcp_server
from app.papers.schemas import PaperMetadata


def test_research_tools(monkeypatch):
    search = AsyncMock(return_value=[
        PaperMetadata(source_provider="openalex", title="BERT", metadata_json="raw provider payload")
    ])
    monkeypatch.setattr(mcp_server.clients["openalex"], "search", search)

    async def check():
        async with create_connected_server_and_client_session(mcp_server.server) as session:
            tools = {tool.name: tool for tool in (await session.list_tools()).tools}
            assert set(tools) == {
                "search_papers", "get_paper", "citation_graph", "search_web", "search_profile",
                "suggest_benchmarks", "analyze", "key_findings", "generate_gaps", "verify",
            }
            assert tools["search_papers"].inputSchema["required"] == ["query"]
            for args in ({}, {"query": "  "}, {"query": "BERT", "limit": 21}):
                assert (await session.call_tool("search_papers", args)).isError
            search.assert_not_called()
            result = await session.call_tool("search_papers", {"query": "BERT", "limit": 1})
            assert not result.isError
            paper = result.structuredContent["result"][0]
            assert paper["title"] == "BERT"
            assert "raw provider payload" not in str(paper)
            search.assert_awaited_once()

    asyncio.run(check())
