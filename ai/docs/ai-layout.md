# AI service layout

`app/main.py` is the only composition root. It creates FastAPI and mounts
routers; it must not contain domain logic or direct calls to external services.

```text
app/
├── api/                 HTTP routes only
│   ├── papers.py        paper search/detail and lightweight OpenAlex proxy
│   ├── analysis.py      POST /api/v1/papers/analyze
│   └── clarification.py M2 routes and mounting helper
├── core/                shared configuration and errors
├── papers/              OpenAlex/Semantic Scholar adapters + normalized models
├── analysis/            Claude extraction, schemas, prompts and full-text fetcher
└── clarification/       M2 workflow, LLM adapter, state rules and SQLite store
└── directions/          M6 gap verification: query planning, stance classification,
                         verdict synthesis and research directions (POST /api/v1/verification/gaps/verify)
```

Tests are grouped by module under `tests/unit/{papers,analysis,clarification,gaps,directions}`;
cross-layer endpoint tests belong in `tests/integration/`.

## Request paths

```text
GET /api/v1/papers/search
  api/papers.py → papers/{openalex,semanticscholar}.py → papers/models.py

POST /api/v1/papers/analyze
  api/analysis.py → analysis/service.py → analysis/{prompts,fulltext,schemas}.py

POST /api/v1/clarification/projects/{project_id}/sessions/{session_id}/turns
  api/clarification.py → clarification/runtime.py → clarification/workflow.py
  → clarification/{llm,store,rules}.py
```

## Boundaries

- `api/` validates HTTP input and translates it to domain calls. It must not
  access SQLite, call an LLM SDK, or contain prompts.
- `papers/`, `analysis/`, and `clarification/` own their respective business
  logic. Cross-domain dependencies go through explicit imports, not `main.py`.
- LangChain/LangGraph are intentionally limited to `clarification/llm.py` and
  `clarification/workflow.py`; rules, schemas, persistence and routes remain
  framework-independent and straightforward to unit test.
- `tests/contract/test_openapi.py` protects public route/method compatibility
  during future folder refactors.
