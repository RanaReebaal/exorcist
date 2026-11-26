# Requirements: MCP server and demo agents

## Introduction
An MCP server lets an AI assistant (Claude, Kiro) question and control Exorcist. A demo package runs three toy agents, one of which loops, so the video and judges can see a banishing happen live.

## Requirements

### Requirement 1: MCP tools
**User story:** As a developer using an AI assistant, I want to ask about agent spending in plain language.

**Acceptance criteria**
1. THE MCP server SHALL run over stdio and read `EXORCIST_URL` (default `http://localhost:8787`).
2. THE server SHALL expose these tools:
   - `who_is_haunting({ customer_id?, since? })`: agents ranked by spend, with state and budget use.
   - `spend_report({ group_by: "agent"|"customer", since? })`: totals in USD.
   - `banish_agent({ agent_id, reason? })`.
   - `resurrect_agent({ agent_id, new_limit_usd? })`.
   - `set_budget({ scope, id, limit_usd, period })`.
3. WHEN the Exorcist server is unreachable THE tool SHALL return a clear error message, not crash.
4. Tool outputs SHALL include USD amounts with units and short plain-language summaries.

### Requirement 2: Demo agents
**User story:** As a judge, I want to see Exorcist stop a runaway agent in under a minute, without API keys.

**Acceptance criteria**
1. `npm run demo` SHALL start three agents for customers ACME and Globex:
   - `support-bot`: one call every 3s.
   - `research-agent`: bursts.
   - `loopy-agent`: a retry loop that never stops.
2. THE demo SHALL set budgets so that `loopy-agent` is banished within about 30–60 seconds and the others stay active.
3. THE demo SHALL work in mock mode with no keys, and SHALL also accept `--real` to use real providers from env.
4. WHEN an agent gets HTTP 402 THE demo agent SHALL log "banished" and stop.

### Requirement 3: Judge access
**Acceptance criteria**
1. The README SHALL give a one-command start: `npm install && npm run dev:mock`. This starts the server, the dashboard and the demo.
2. A hosted demo URL SHALL run in mock mode with demo agents restarting every few minutes.
3. The repo SHALL include an Apache-2.0 LICENSE, visible in GitHub's About section.
