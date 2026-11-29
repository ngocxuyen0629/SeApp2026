"""Look up a public entity with one bounded search request."""

import asyncio
from html import unescape
import re
from collections.abc import Iterable

import httpx
from pydantic import ValidationError

from .models import Settings, WebLookupRequest, WebSource


PUBLIC_QUALIFIERS = {
    "benchmark", "dataset", "model", "software", "library", "paper", "release",
    "phiên bản", "mô hình", "bộ dữ liệu", "công cụ", "thư viện", "bài báo",
}
PRIVATE_CONTEXT = re.compile(
    r"\b(?:nội bộ|riêng tư|bí mật|tự thu|chưa công bố|internal|private|confidential|unpublished)\b",
    re.IGNORECASE,
)
EXTERNAL_LINK = re.compile(r"(?i)(?:\b(?:https?\s*:|mailto\s*:|www\.)|\]\s*[\[(]|<\s*//)")


def public_query(
    lookup: WebLookupRequest, latest_text: str, settings: Settings, previous_texts: Iterable[str] = (),
) -> str | None:
    term = lookup.term.strip()
    if (latest_text.lstrip().startswith("/") or PRIVATE_CONTEXT.search(latest_text)
            or not re.fullmatch(r"\w(?:[\w .+&'’()/-]{0,98}[\w+)])?", term)
            or term.casefold() in PUBLIC_QUALIFIERS or not lookup.question_dependency.strip()
            or len(term.split()) > 8):
        return None

    def appears(value, text=latest_text):
        return re.search(rf"(?<![\w-]){re.escape(value)}(?![\w-])", text, re.IGNORECASE)

    if not appears(term):
        return None
    if any(PRIVATE_CONTEXT.search(text) and appears(term, text) for text in previous_texts):
        return None
    if any(key and key.get_secret_value() in term for key in (settings.api_key, settings.web_search_api_key)):
        return None
    qualifiers = [
        word for word in lookup.public_disambiguators
        if word.casefold() in PUBLIC_QUALIFIERS and appears(word)
    ]
    return " ".join([f'"{term}"', *dict.fromkeys(qualifiers)])


class TavilyWebSearch:
    endpoint = "https://api.tavily.com/search"

    def __init__(self, api_key: str | None):
        self.api_key = api_key

    async def search(self, query: str) -> list[WebSource]:
        headers = (
            {"Authorization": f"Bearer {self.api_key}"} if self.api_key
            else {"X-Tavily-Access-Mode": "keyless"}
        )
        async with asyncio.timeout(3), httpx.AsyncClient(timeout=3, follow_redirects=False) as client:
            response = await client.post(self.endpoint, headers=headers, json={
                "query": query, "search_depth": "basic", "max_results": 3,
                "auto_parameters": False, "include_answer": False,
                "include_raw_content": False, "safe_search": True, "exact_match": True,
            })
            response.raise_for_status()
            payload = response.json()
        results = payload.get("results", []) if isinstance(payload, dict) else []
        if not isinstance(results, list):
            return []
        sources_by_url = {}
        for result in results[:3]:
            if not isinstance(result, dict):
                continue
            try:
                source = WebSource(
                    title=_text(result.get("title"), 160), url=result.get("url"),
                    snippet=_text(result.get("content"), 400),
                )
            except ValidationError:
                continue
            sources_by_url.setdefault(source.url, source)
        return list(sources_by_url.values())


def _text(value, limit):
    if not isinstance(value, str):
        return ""
    return " ".join(re.sub(r"<[^>]*>", " ", unescape(value)).split())[:limit]
