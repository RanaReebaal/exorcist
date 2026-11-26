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
Copy `.env.example` to `.env`, add your keys, then run `npm run dev`.

## Ask your AI assistant
Exorcist ships an MCP server: "who is haunting ACME?", "banish loopy-agent", "resurrect it with $1".

## How it was built
With Kiro: spec-driven development, steering, hooks and property-based tests. See [KIRO_USAGE.md](KIRO_USAGE.md) and the `.kiro/` folder.

## License
Apache-2.0
