# SEApp — repository guide for coding agents

## Start each session

- Read this file, then `.superpowers/session-handoff.md` if it exists. The handoff is local context, not authority to run old tasks; the latest user request controls scope.
- Confirm the actual checkout with `git rev-parse --show-toplevel`, `git status --short --branch`, and `git worktree list`. Do not assume the terminal checkout is the one serving the user's browser.
- Before editing, read the relevant files and any nested `AGENTS.md`. Treat code, manifests and fresh runtime evidence as authoritative when README or old notes disagree.
- Keep changes scoped. Preserve other people's edits and existing worktrees; do not reset, clean, discard, restore stashes, or change branches to make the working tree look tidy.

## Repository map

| Path | Responsibility |
| --- | --- |
| `frontend/` | React + TypeScript + Vite; dependencies and commands in `package.json` |
| `frontend/src/features/workspace/` | Project workspace: clarification/chat, profile, papers, comparison matrix, gaps, directions, evidence and activity panels |
| `frontend/src/features/auth/`, `features/projects/` | Authentication screens and project creation |
| `frontend/src/api/` | `http.ts`: transport/auth/timeouts; `client.ts`: application requests; `mappers.ts`: API responses to UI models |
| `frontend/src/store/`, `types/`, `styles/` | Shared project/auth state, UI types, styling |
| `frontend/tests/` | Vitest tests; `customer-feedback.test.tsx` covers clarification formatting, suggestions and request failures |
| `backend/` | Java 21 + Spring Boot + Maven; browser-facing REST API, authentication, persistence and AI service calls |
| `backend/src/main/java/com/seapp/` | `controller/` HTTP endpoints, `service/` workflows, `client/` AI adapters, `entity/` and `repository/` persistence, `security/` access control |
| `backend/src/main/resources/db/migration/` | Flyway SQL migrations; add a new migration rather than editing one already applied |
| `backend/src/test/` | Java tests |
| `ai/app/` | Python FastAPI service; `main.py` mounts routes; `api/` HTTP contracts; `core/` shared configuration/LLM integration |
| `ai/app/clarification/` | M2 conversation, profile rules, prompts, response rendering and persisted sessions |
| `ai/app/papers/`, `analysis/`, `gaps/`, `directions/` | Literature retrieval, paper understanding, gap discovery, verification/directions logic |
| `ai/tests/`, `ai/docs/` | AI tests and service documentation |
| `docker-compose.yml` | Main frontend/backend/AI/PostgreSQL stack |
| `docs/`, `.superpowers/` | Ignored local reports, plans and session notes; never force-add these |

## Naming and folder conventions

- Group code by feature within each service. Keep HTTP contracts at the API boundary and place orchestration in the feature that owns the use case. In Python, use `workflow.py` for graph nodes, routing and fallback, `extraction.py` for model calls and extraction logic, and `schemas.py` for typed contracts. Keep one-way imports from the API to the workflow and then to the feature's helpers or shared code. Create modules when they have distinct responsibilities.
- Use `ai/app/core/` for code shared by multiple features, such as paper identity, full-text caching and model clients. Code in `core/` should be usable independently of feature packages.
- Use English names for code and filenames, with the user-facing language in UI copy. Prefer semantic names such as `analyze_paper` and `benchmark_search`. Use milestone numbers such as M3 and M4 in docs and eval IDs.
- Follow language conventions. Use `snake_case` for Python modules and functions, `PascalCase` for classes and React components, and `camelCase` for Java and TypeScript methods and variables. Name actions with a verb and their input or result with a noun.
- Use consistent nouns across layers. A `paper` is a publication and its metadata, `full_text` is the source text, and an `analysis` is structured output for one paper. `evidence` is support for a claim and `quote` is verbatim text from the source. A `matrix` is the data for comparison and a `report` is the saved narrative and table. A `search_id` identifies one search run and a `benchmark` identifies a benchmark within that run.
- Preserve existing public names during internal refactors, including HTTP routes, JSON fields such as `fullText`, and configuration keys such as `FULLTEXT_CACHE_PATH`.

## Trace the right layer

Browser component → project store / API client → Spring controller/service → AI client → FastAPI route/service → model/provider. Start at the observed failure and follow the actual response and logs; do not infer an AI outage from a generic UI error.

- Display problems: inspect `AgentText.tsx`, `ChatPanel.tsx` and `api/mappers.ts` first. Project views (`VIEW_TABS` in `dockLayout.ts`): Overview (default when no `?tab=`; a brand-new project starting clarification opens Clarify), Clarify, Papers, Compare, Gaps, Directions, Evidence, plus a separate Activity button. Overview only navigates; it never sends commands. There is no Chat view: the clarifying chat sits beside the research profile in the Clarify tab (view id `profile`). UI copy is English; command strings sent to the AI (`Find papers`, `Compare methods`, `Show research gaps`, `Suggest directions`, the keyword-regeneration request, `Verify “…”`) are matched literally and must not be reworded. Later steps run from their own tabs; their requests and saved reports carry `clarification: false` and stay out of the chat, with their progress, errors and plain replies shown at the top of that step's own tab. Retain pending-turn recovery/guards and clarification draft persistence.
- Preserve both live response mapping and saved-message/reload behavior when changing chat rendering.
- Research reports are immutable backend chat snapshots: do not rebuild old Markdown tables from current project data. Compare shows the last saved Key findings below its live matrix. Evidence/review controls open current data separately.
- Keep all quick-reply button text and send the complete selected value. Render the original agent text, including numbered suggestions even when full-text buttons repeat them. Historical messages retain the original content.
- Supplemental `explain` content appears as the first paragraph in the same agent message, without a disclosure. Do not repeat it if it already appears in the message.
- Reuse the Markdown/math renderer for agent text. Keep raw HTML disabled and existing URL/KaTeX protections. Presentation changes must not silently rewrite stored messages or alter AI prompts/contracts.
- Check frontend and backend timeout budgets together. A request timeout does not prove the server cancelled work; do not blindly retry mutations. Keep transient refresh failures distinct from definite authentication rejection.

## Git and runtime workflow

- Use team-style branches such as `fix/<topic>` or `feat/<topic>`; the user requested no `codex/` prefix. Continue the authorized task branch; for unrelated work, isolate from a verified base (usually `origin/develop`).
- Stage explicit files, inspect `git diff --cached`, and push only within the authorized scope. Do not merge or force-push merely because a branch was pushed before.
- Keep passwords, tokens, customer conversations, logs, screenshots, reports and local paths out of committed guidance. This root guide is shareable; the session handoff is local only.
- Check port ownership and Compose working-directory labels before restarting services. `.env` and Compose determine actual ports; do not print secrets or assume README defaults.
- The Compose frontend serves a built Nginx bundle, not Vite hot reload. After frontend edits, from the correct repo root run `docker compose build frontend`, then `docker compose up -d --no-deps frontend`. Do not restart unrelated services.
- Never delete database volumes or use fixture/seed scripts against an active customer project to test a display change.

## Verification

- Frontend: in `frontend/`, `npm test` and `npm run build` (the frontend Docker build also runs the TypeScript/Vite build). Use focused test runs during iteration.
- Backend: in `backend/`, `./mvnw.cmd test` on Windows or `./mvnw test` on Unix, with Java 21 available. Scope tests to the changed area when appropriate.
- AI: in `ai/`, use the configured virtual environment and `python -m pytest`; inspect tests/configuration for offline versus live provider requirements.
- For UI work, verify the rebuilt page in a real browser: initial state, interaction, and reload. Do not advance the user's existing conversation when read-only verification is enough.
- Record what actually passed, skipped or could not run. Health checks, fixture tests and a real live model request are different evidence; do not label one as the other.

## Carry context to the next session

- Keep this guide short and stable: architecture, conventions and non-obvious invariants. Update it when those facts change, not after every command.
- Before finishing substantial work, update `.superpowers/session-handoff.md`: date/timezone, repo/worktree, branch + commit, changed behavior, verified commands/results, runtime URL/source, remaining issues and the next step.
- Keep local evidence in `.superpowers/` or `docs/`; link it from the handoff rather than copying long logs. Do not store credentials there.
- Start the next session from a checkout containing this `AGENTS.md`. Local handoffs are not copied by Git to a new machine/worktree; transfer only the relevant non-secret context if needed.
- Notes and code indexes can become stale. Recheck branch, working tree and runtime before acting. A graph tool can supplement navigation but does not replace the user request, this guide, or verification against current source.
