"""Probe synthetic prompts with --live and optionally --responses. Never send project data."""
import argparse
import json
from time import perf_counter
from uuid import uuid4

import httpx

from app.core.config import settings
from app.core.llm.usage import token_usage


def completed_response(response):
    for line in response.iter_lines():
        if line.startswith("data:"):
            payload = line[5:].strip()
            if payload and payload != "[DONE]":
                event = json.loads(payload)
                if event.get("type") == "response.completed":
                    return event["response"]
    raise ValueError("Missing response.completed")


def probe(client, model, explicit, responses=False):
    # Unique synthetic corpus per pair. Change only the suffix between requests.
    prefix = f"Trial {uuid4().hex}. Reply with only the requested digit.\n" + "".join(
        f"Example {i}: math, language, retention.\n" for i in range(170)
    )
    endpoint = "responses" if responses else "chat/completions"
    block = {"type": "input_text" if responses else "text", "text": prefix}
    body = {"model": model}
    if responses:
        body.update(store=False, stream=True, max_output_tokens=64)
    else:
        body.update(max_completion_tokens=64)
    if explicit:
        block["prompt_cache_breakpoint"] = {"mode": "explicit"}
        body["prompt_cache_options"] = {"mode": "explicit"}
    for digit in ("3", "7"):
        body["input" if responses else "messages"] = [
            {"role": "developer" if responses else "system", "content": [block]},
            {"role": "user", "content": f"Return {digit}"},
        ]
        start = perf_counter()
        result = {"model": model, "endpoint": endpoint, "explicit": explicit, "trial": digit}
        try:
            response = client.post(endpoint, json=body)
            result["status"] = response.status_code
            if response.is_success:
                data = completed_response(response) if responses else response.json()
                usage = data.get("usage") or {}
                text = ("".join(part["text"] for item in data["output"] for part in item.get("content", [])
                                if part["type"] == "output_text") if responses
                        else data["choices"][0]["message"]["content"])
                result.update(correct=text.strip() == digit, **token_usage(None, usage))
            elif response.status_code in (400, 422):
                # Do not echo a gateway error body (it can contain request data).
                result["rejected_option"] = next(
                    (field for field in ("prompt_cache_breakpoint", "prompt_cache_options")
                     if field in response.text), None)
        except (httpx.HTTPError, ValueError, KeyError, IndexError, AttributeError) as exc:
            result["error"] = type(exc).__name__
        print(json.dumps({**result, "seconds": round(perf_counter() - start, 3)}), flush=True)
        if not result.get("correct"):
            break


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--live", action="store_true", required=True, help="Send up to eight billable requests")
    parser.add_argument("--responses", action="store_true", help="Probe streaming Responses")
    args = parser.parse_args()
    if not settings.llm_api_key or not settings.llm_base_url:
        parser.error("Configure the LLM gateway first")
    with httpx.Client(base_url=settings.llm_base_url, timeout=45, headers={
        "Authorization": f"Bearer {settings.llm_api_key.get_secret_value()}",
    }) as gateway:
        for name in dict.fromkeys([settings.m4_llm_model, settings.m5_llm_model]):
            for mode in ((False,) if args.responses else (False, True)):
                probe(gateway, name or settings.llm_model, mode, args.responses)
