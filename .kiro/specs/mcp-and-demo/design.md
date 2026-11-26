# Design: MCP server and demo agents

## `packages/mcp`
- Uses `@modelcontextprotocol/sdk` with the `StdioServerTransport`.
- Each tool validates input with zod and calls the server's REST API:
  - `who_is_haunting` uses `GET /api/agents` and `/api/spend?group_by=agent`.
  - `spend_report` uses `GET /api/spend`.
  - `banish_agent` uses `POST /api/agents/:id/banish`.
  - `resurrect_agent` uses `POST /api/agents/:id/resurrect`.
  - `set_budget` uses `PUT /api/budgets/:scope/:id`.
- Output: a text summary, e.g. "loopy-agent (ACME) is banished: $0.0123 of $0.0100 daily budget", plus a JSON block.
- Kiro config example in the README (`.kiro/settings/mcp.json`):
  ```json
  { "mcpServers": { "exorcist": { "command": "node", "args": ["packages/mcp/dist/index.js"], "env": { "EXORCIST_URL": "http://localhost:8787" } } } }
  ```

## `packages/demo`
- `agents.ts` defines three agents as simple async loops calling `POST /v1/chat`.
- `run.ts` first calls `PUT /api/budgets` to set:
  - `loopy-agent`: tight daily limit, sized from the mock price so banishing happens around 30–60s.
  - `support-bot` and `research-agent`: generous limits.
  - ACME and Globex customers: medium limits.
- On 402, the agent prints a banished message and exits its loop.
- `--real` picks models from env (cheap ones: a mini or flash-lite model per provider).

## Hosting (judges)
- One container running the server, built dashboard and demo in mock mode.
- A cron-like interval resets the demo agents every 5 minutes (resurrect all, reset spend for demo customers).
- Deploy target: any free container host. The URL goes in the README and on Devpost.

## Testing
- MCP: run the server, then call each tool with the MCP Inspector (`npx @modelcontextprotocol/inspector`), and also from Kiro itself. Note both in KIRO_USAGE.md.
- Demo: in mock mode, `loopy-agent` must be banished within 60s across 3 consecutive runs.
