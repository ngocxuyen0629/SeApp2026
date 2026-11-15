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
| `compose.m6*.yml`, `scripts/m6/` | Isolated M6 runtime and smoke/fixture tools; inspect targets before seeding or running |
| `docs/`, `.superpowers/` | Ignored local reports, plans and session notes; never force-add these |

## Trace the right layer

Browser component → project store / API client → Spring controller/service → AI client → FastAPI route/service → model/provider. Start at the observed failure and follow the actual response and logs; do not infer an AI outage from a generic UI error.

- Display problems: inspect `AgentText.tsx`, `ClarifyAgent.tsx`, `ChatPanel.tsx` and `api/mappers.ts` first.
- Preserve both live response mapping and saved-message/reload behavior when changing chat rendering.
- Research reports are immutable backend chat snapshots: do not rebuild old Markdown tables from current project data. Slash tool selection fills a command draft; sending executes it with the full trailing request. Evidence/review controls open current data separately.
- Keep all quick-reply button text and send the complete selected value. Render the original agent text, including numbered suggestions even when full-text buttons repeat them. Historical messages retain the original content.
- Supplemental `explain` content is collapsed under **Giải thích thêm**, with click/keyboard open and close. Questions and choices remain visible. New questions start collapsed.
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
