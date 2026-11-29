"""Run a local M2 A/B service with frozen Tavily search results."""

import argparse
import os
from pathlib import Path
import re

import uvicorn
from fastapi import Body, FastAPI, Header, HTTPException

from app.api.clarification import mount
from app.clarification.web_search import TavilyWebSearch


SOURCES = {
    "lacunaflow-26": [
        {
            "url": "https://example.test/lacunaflow-26",
            "title": "LacunaFlow-26 dataset documentation",
            "content": "LacunaFlow-26 provides two data modalities: screen recordings and interaction event logs.",
        },
    ],
    "moritrace": [
        {
            "url": "https://example.test/moritrace-tool",
            "title": "MoriTrace interaction recorder documentation",
            "content": "MoriTrace is a tool that records interactions in educational labs.",
        },
        {
            "url": "https://example.test/moritrace-dataset",
            "title": "MoriTrace corpus documentation",
            "content": "MoriTrace is a dataset of annotated interaction traces. It is unrelated to the recording tool of the same name.",
        },
    ],
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--search", choices=("on", "off"), required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    args = parser.parse_args()
    os.environ.update(
        CLARIFICATION_WEB_SEARCH_ENABLED=str(args.search == "on").lower(),
        TAVILY_API_KEY="m2-fixture-search-key",
        CLARIFICATION_DATA_DIR=str(args.data_dir.resolve()),
    )
    TavilyWebSearch.endpoint = f"http://127.0.0.1:{args.port}/fixture/search"
    app = FastAPI()
    mount(app)

    @app.post("/fixture/search")
    def search(query: str = Body(embed=True), authorization: str = Header()):
        if authorization != "Bearer m2-fixture-search-key":
            raise HTTPException(401)
        results = next((rows for name, rows in SOURCES.items() if re.search(
            rf"(?<![\w-]){re.escape(name)}(?![\w-])", query, re.IGNORECASE,
        )), [])
        return {"results": results}

    uvicorn.run(app, host="127.0.0.1", port=args.port, access_log=False)


if __name__ == "__main__":
    main()
