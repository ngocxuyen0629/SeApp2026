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
    "decision models": [
        {
            "url": "https://blog.cloudflare.com/clef-decision-models/",
            "title": "Introducing Clef: our open-source decision models",
            "content": "Clef and TypeSafe Jev are typed decision models. They answer structured questions with choices and probabilities.",
        },
        {
            "url": "https://arxiv.org/abs/2004.07219",
            "title": "D4RL: Datasets for Deep Data-Driven Reinforcement Learning",
            "content": "Offline reinforcement learning learns policies for sequential decision-making from static datasets such as D4RL.",
        },
    ],
    "ssl": [
        {
            "url": "https://proceedings.mlr.press/v119/chen20j.html",
            "title": "SimCLR: A Simple Framework for Contrastive Learning of Visual Representations",
            "content": "SimCLR is a contrastive self-supervised learning method for learning visual representations.",
        },
        {
            "url": "https://arxiv.org/abs/2001.07685",
            "title": "FixMatch: Simplifying Semi-Supervised Learning with Consistency and Confidence",
            "content": "In FixMatch, SSL refers to semi-supervised learning with labeled and unlabeled examples.",
        },
    ],
    "grounding": [
        {
            "url": "https://arxiv.org/abs/1505.04870",
            "title": "Flickr30k Entities: Region-to-Phrase Correspondences",
            "content": "This benchmark grounds language in an image by localizing entity mentions to image regions.",
        },
        {
            "url": "https://arxiv.org/abs/2305.14627",
            "title": "ALCE: Enabling Large Language Models to Generate Text with Citations",
            "content": "ALCE evaluates whether generated answers are supported by retrieved evidence and citations.",
        },
    ],
    "longbench": [
        {
            "url": "https://arxiv.org/abs/2308.14508",
            "title": "LongBench: A Bilingual, Multitask Benchmark for Long Context Understanding",
            "content": "Original LongBench covers 21 datasets in English and Chinese across six task categories.",
        },
        {
            "url": "https://arxiv.org/abs/2412.15204",
            "title": "LongBench v2: Towards Deeper Understanding and Reasoning on Realistic Long-context Multitasks",
            "content": "LongBench v2 is a distinct set of 503 multiple-choice questions about realistic long-context tasks.",
        },
    ],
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
