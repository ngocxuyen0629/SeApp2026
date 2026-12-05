import asyncio
import json
import os
import re
from time import perf_counter

import httpx


URL = "https://generativelanguage.googleapis.com/v1beta/decisions"
MODEL = "gemini-decision-1"
DEFAULT_ROUTE = ("extract", "tailored")
SEARCH_ONLY = re.compile(
    r"(?:tìm|tra cứu)(?: ngay)?(?: giúp (?:mình|tôi|em))?"
    r" (?:\d+ )?(?:bài báo|bài|tài liệu|paper)(?: liên quan)?"
    r"(?: (?:giúp (?:mình|tôi|em)|với|nhé))*"
)
QUESTIONS = {
    "intent": {
        "type": "choice",
        "instructions": "Identify whether the latest Vietnamese user message only asks to retrieve papers on the already-discussed topic.",
        "criteria": {
            "search_only": "Only asks for related papers, with no new research information or topic. A requested number of papers is allowed.",
            "extract": "Provides new information, changes or confirms scope, asks advice, or otherwise needs clarification analysis.",
        },
    },
    "style": {
        "type": "choice",
        "instructions": "If SEApp's rules determine that one research field is missing after this user turn, judge whether a short standard question about that field is sufficient.",
        "criteria": {
            "template": "A normal clarification turn, including ordinary research facts, straightforward corrections, and requests to retrieve papers. A focused question about the missing field suffices.",
            "tailored": "User explicitly asks for suggestions, options, examples or explanations, or the message is too ambiguous for a standard question.",
        },
    },
}


def accepts(answer, choice, threshold):
    return (
        answer.get("choice") == choice
        and float(answer.get("probabilities", {}).get(choice, 0)) >= threshold
    )


def choose_route(text, answers):
    simple_search = SEARCH_ONLY.fullmatch(" ".join(text.casefold().split()).rstrip(".!?"))
    intent = "search_only" if simple_search and accepts(answers.get("intent", {}), "search_only", 0.90) else "extract"
    style = "template" if accepts(answers.get("style", {}), "template", 0.80) else "tailored"
    return intent, style


async def decide(llm, message, question, session_id):
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        return DEFAULT_ROUTE
    payload = {
        "model": MODEL,
        "input": json.dumps({
            "latest_user_message": message.text,
            "pending_profile_field": question.field if question else None,
        }, ensure_ascii=False),
        "questions": QUESTIONS,
    }

    async def request():
        return await llm.http_async_client.post(
            URL, json=payload, headers={"x-goog-api-key": key}, timeout=4, follow_redirects=False,
        )

    start = perf_counter()
    route, usage, status = DEFAULT_ROUTE, {}, None
    error = None
    try:
        if llm.event_loop and llm.event_loop is not asyncio.get_running_loop():
            response = await asyncio.wrap_future(asyncio.run_coroutine_threadsafe(request(), llm.event_loop))
        else:
            response = await request()
        status = response.status_code
        response.raise_for_status()
        result = response.json()
        usage = result.get("usage", {})
        route = choose_route(message.text, result["answers"])
    except (httpx.HTTPError, ValueError, TypeError, KeyError, AttributeError) as exc:
        error = type(exc).__name__
    print("DECISION_METRIC " + json.dumps({
        "session": str(session_id), "message": str(message.id), "intent": route[0], "style": route[1],
        "http": status, "error": error, "ms": round((perf_counter() - start) * 1000, 1),
        "input_tokens": usage.get("total_input_tokens"), "output_tokens": usage.get("total_output_tokens"),
    }), flush=True)
    return route
