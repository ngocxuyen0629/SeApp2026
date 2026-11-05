"""M5 uses the same LangChain tool-calling gateway as the other AI modules."""
import asyncio
import time
from unittest.mock import AsyncMock, Mock

from langchain_core.messages import AIMessage

from app.gaps.runtime import provider_call


def test_provider_call_binds_tools_and_invokes_gateway():
    message = AIMessage(content="", tool_calls=[{
        "name": "generate_candidates", "args": {"candidates": []}, "id": "call-1",
    }])
    bound = Mock(ainvoke=AsyncMock(return_value=message))
    client = Mock()
    client.bind_tools.return_value = bound
    runtime = {"client": client, "model": "test"}
    tools = [{"type": "function", "function": {"name": "generate_candidates"}}]
    messages = [{"role": "user", "content": "snapshot"}]

    result = asyncio.run(provider_call(runtime, time.monotonic() + 10, "generate_candidates", {
        "tools": tools, "tool_choice": "generate_candidates", "messages": messages,
    }))

    assert result is message
    client.bind_tools.assert_called_once_with(tools, tool_choice="generate_candidates")
    bound.ainvoke.assert_awaited_once_with(messages)
    assert runtime["providerAttempts"] == 1
