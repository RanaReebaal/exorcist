---
inclusion: always
---

# Tech rules

## Stack
- TypeScript everywhere, Node 20+, `"type": "module"`.
- npm workspaces monorepo:
  - `packages/server`: Hono HTTP server (proxy, ledger, budget, WebSocket events, REST for the dashboard).
  - `packages/dashboard`: Vite + React + TypeScript single-page app.
  - `packages/mcp`: MCP server using `@modelcontextprotocol/sdk` over stdio, talking to the server's REST API.
  - `packages/demo`: scripts that run three toy agents against the proxy.
- Ports: server on `8787` (`PORT` env overrides), dashboard dev server on `5173`. In production the server also serves the built dashboard.
- Storage: SQLite via `better-sqlite3`, file `data/exorcist.db`, created on first run with migrations in code.
- Tests: `vitest` for unit tests, `fast-check` for property-based tests.
- Money is stored as **integer micro-dollars** (1 USD = 1,000,000). Never use floating point for stored amounts.

## Providers
- `openai`, `anthropic`, `gemini`, `local` (any OpenAI-compatible base URL, e.g. a local Qwen server) and `mock`.
- Each provider adapter converts the unified request to the provider's native API and returns a unified response with `usage: { inputTokens, outputTokens, cachedInputTokens }`.
- `mock` returns deterministic fake text and usage computed from prompt length, with no network calls. `EXORCIST_MODE=mock` forces all calls to the mock provider.

## Secrets
- API keys come only from environment variables (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `LOCAL_BASE_URL`).
- Never commit keys, `.env` files or the SQLite database. Provide `.env.example` with empty values.
- Never log prompts or keys. Log only ids, model, token counts and cost.

## Code style
- Small pure functions for pricing and budget decisions so they can be property-tested.
- Validate every request body with `zod`.
- Errors are JSON: `{ "error": { "code": string, "message": string } }`.
- No `any`. Strict TypeScript.

## Verification
- A feature is not done until it has been run against the real thing it claims to work with (a real provider call, a real MCP client, the dashboard in a browser), not only against mocks. Record what was run in `KIRO_USAGE.md`.
