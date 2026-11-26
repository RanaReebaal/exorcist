# How Kiro built Exorcist

Running notes, written during the build. They become the Devpost "how Kiro was used" write-up.

## Kiro surfaces used
- IDE:
- CLI:
- Web / Crew:

## Spec-driven development
Four specs in `.kiro/specs/`: `proxy-ledger`, `budget-guard`, `seance-dashboard`, `mcp-and-demo`.
- How the specs were structured:
- What changed when Kiro worked from specs instead of free prompts:

## Steering
- `product.md` (always), `tech.md` (always), `haunted-ui.md` (only for dashboard files).
- The change that made the biggest difference:

## Hooks
- `pbt-on-pricing-change`: runs property tests when money logic changes.
- `secret-scan`: catches keys before they reach git.
- `readme-sync`: keeps the README honest.
- What each one actually caught:

## Property-based testing
### Bugs caught by property-based tests
- (date) ...

## MCP
- MCP servers connected to Kiro during the build:
- What MCP made possible:

## Real-world checks (not mocks)
| Date | What was run | Result |
|---|---|---|
| 2026-11-26 | Mock server over HTTP: POST /v1/chat returns text, usage, cost, call_id; bad body returns 400 validation_error | Pass |
| 2026-11-26 | Live guard: $0.0005/day budget on loopy-agent; 13 calls allowed, 14th refused 402 `banished` before the provider; tiny call refused while banished; resurrect with $1 lets the next call through; /api/spend?group_by=agent totals match | Pass |
| 2026-11-26 | `npm test` on Windows + Node 24: intermittent "Worker exited unexpectedly" with better-sqlite3 11. Kiro set `pool: "forks"` and `fileParallelism: false`; the crash only stopped after a manual bump to better-sqlite3 12 (Node 24 support). 117/117 tests pass in 5/5 runs | Pass |
| 2026-11-26 | Built server (`node dist/index.js`, mock mode) serving the built dashboard; 3 agents with budgets in Chrome: banished stamp, glow by spend, live `agent.banished` event with reason, Resurrect with a new limit, customer ticker. 375px frame: no horizontal page scroll. Screenshots in `docs/screens/`. Bug found: "Model: not seen yet" for agents whose calls happened before page load | Pass with 1 bug |
| 2026-11-26 | `npm run start:mock` + `npm run demo`: loopy-agent banished after 80 calls ($0.0026) in 42s; support-bot and research-agent stayed active; GET /api/agents now returns the last model | Pass |
| 2026-11-26 | MCP server over stdio with the official MCP SDK client: all 5 tools listed and called (who_is_haunting, spend_report, resurrect_agent, banish_agent, set_budget); with the server down, tools return a clear "cannot reach" error | Pass |
| 2026-11-26 | Real Gemini call through Exorcist (`provider: gemini`). gemini-2.5-flash-lite and 2.0-flash returned 404 ("no longer available to new users"), so Kiro moved rates.json to current models from Google's pricing page. gemini-3.5-flash-lite: Exorcist usage (12 in / 21 out) matches Google's usageMetadata; recorded cost 56 micro-USD = 12×$0.30/M + 21×$2.50/M exactly, not estimated | Pass |
| | One real call each to OpenAI / Anthropic / local; cost vs provider usage (no keys yet) | |
| | MCP tools from MCP Inspector and from Kiro | |
| | Dashboard in browser at 375px and 1440px | |
| | Mock demo: loopy-agent banished within 60s, 3 runs | |

## Pre-existing code disclosure
- Open-source libraries only (listed in package.json). No code copied from earlier projects.
