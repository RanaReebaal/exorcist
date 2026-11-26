# Exorcist 👻

**A ghost hunter for runaway AI agents.**

Exorcist sits between your agents and the LLM providers (OpenAI, Anthropic, Gemini, local models). It prices every call, checks the budget **before** the call is sent, and **banishes** any agent that would overspend. A live séance dashboard shows each agent as a ghost that glows brighter as it spends.

Built for Kiroween 2026 (Frankenstein category).

## What works today
_Kept in sync with the specs by a Kiro hook._

## Run it (no API keys needed)
```bash
npm install
npm run dev:mock
```
Then open http://localhost:5173 and watch `loopy-agent` get banished.

## Use it with real providers
Copy `.env.example` to `.env`, add your keys, then run `npm run dev`. To run the demo agents against real providers: `npm run demo:real` (picks cheap models from the providers you configured; override with `DEMO_OPENAI_MODEL`, `DEMO_ANTHROPIC_MODEL`, `DEMO_GEMINI_MODEL`, `DEMO_LOCAL_MODEL`).

## Production-style start
```bash
npm run build
npm start          # built server on :8787, also serves the built dashboard
npm run start:mock # same, forced to the mock provider
npm run demo       # in another terminal: the three demo agents
```

## Hosted demo
The `Dockerfile` builds a mock-only demo for judges: the server, the dashboard and the three demo agents in one container.

```bash
docker build -t exorcist .
docker run --rm -p 8787:8787 exorcist
```

Open http://localhost:8787. The container sets `EXORCIST_MODE=mock` and `EXORCIST_HOSTED_DEMO=1`. In this mode the server runs the demo agents in a loop. Within about a minute `loopy-agent` is banished. Every 5 minutes the server stops the agents, deletes the ledger rows, budgets and agent state for `support-bot`, `research-agent`, `loopy-agent`, ACME and Globex, makes open dashboards reload, and starts the agents again.

- It never calls real providers: the server refuses to start with `EXORCIST_HOSTED_DEMO=1` unless `EXORCIST_MODE=mock`, and the agents get no API keys.
- The server listens on `PORT` (default 8787). On Render or a similar host, deploy the Dockerfile and the platform's `PORT` is used. Set the health check path to `/api/agents`.
- The container runs as the non-root `node` user and keeps SQLite in `/app/data`, which is lost when the container is replaced.
- `EXORCIST_DEMO_RESET_MS` changes the reset interval (default 300000).

## Ask your AI assistant
Exorcist ships an MCP server: "who is haunting ACME?", "banish loopy-agent", "resurrect it with $1".

Tools: `who_is_haunting`, `spend_report`, `banish_agent`, `resurrect_agent`, `set_budget`.

Build it once (`npm run build`), start the Exorcist server, then add this to `.kiro/settings/mcp.json` (or your MCP client's config):

```json
{
  "mcpServers": {
    "exorcist": {
      "command": "node",
      "args": ["packages/mcp/dist/index.js"],
      "env": { "EXORCIST_URL": "http://localhost:8787" }
    }
  }
}
```

If the Exorcist server is not running, each tool replies with a clear "cannot reach the server" message.

## How it was built
With Kiro: spec-driven development, steering, hooks and property-based tests. See [KIRO_USAGE.md](KIRO_USAGE.md) and the `.kiro/` folder.

## License
Apache-2.0
