# Requirements: Proxy and spend ledger

## Introduction
Agents send chat requests to Exorcist instead of directly to an LLM provider. Exorcist forwards each request, prices it from the real token usage and records it in a ledger tagged with the agent and customer that caused it.

## Requirements

### Requirement 1: Unified chat endpoint
**User story:** As an agent developer, I want one endpoint for every provider, so that I can switch models without changing my agent code.

**Acceptance criteria**
1. WHEN a client sends `POST /v1/chat` with `agent_id`, `customer_id`, `provider`, `model` and `messages` THE SYSTEM SHALL forward the request to that provider and return `{ text, usage, cost_usd, call_id }`.
2. WHEN `agent_id`, `customer_id`, `provider`, `model` or `messages` is missing or invalid THE SYSTEM SHALL return HTTP 400 with a JSON error and SHALL NOT call any provider.
3. WHEN `provider` is not one of `openai`, `anthropic`, `gemini`, `local`, `mock` THE SYSTEM SHALL return HTTP 400.
4. WHEN `EXORCIST_MODE=mock` is set THE SYSTEM SHALL route every call to the mock provider regardless of `provider`, and SHALL mark the ledger row as mocked.
5. WHEN the upstream provider returns an error THE SYSTEM SHALL return HTTP 502 with the provider's status code and SHALL record the failed call with cost 0.

### Requirement 2: Pricing
**User story:** As a team lead, I want every call priced exactly, so that the totals match what providers will bill.

**Acceptance criteria**
1. THE SYSTEM SHALL compute cost from a pricing table keyed by `provider/model` with per-million-token prices for input, cached input and output.
2. THE SYSTEM SHALL store cost as integer micro-dollars.
3. WHEN a model is not in the pricing table THE SYSTEM SHALL price the call with the most expensive model of the same provider and SHALL flag the row `price_estimated = true`.
4. THE SYSTEM SHALL price `local` and `mock` calls at 0 unless a price is configured.
5. Pricing SHALL be a pure function `price(usage, rates) -> microUsd` that is never negative and never decreases when any token count increases.

### Requirement 3: Ledger
**User story:** As a team lead, I want a permanent record of every call, so that I can see who spent what.

**Acceptance criteria**
1. WHEN a call completes THE SYSTEM SHALL insert a ledger row with `call_id`, timestamp, `agent_id`, `customer_id`, provider, model, input/cached/output tokens, cost, status and mocked flag.
2. THE SYSTEM SHALL expose `GET /api/spend?group_by=agent|customer&since=ISO` returning totals in micro-dollars and USD.
3. THE SYSTEM SHALL emit a WebSocket event `call.recorded` on `/ws` for every ledger row so the dashboard updates live.
4. THE SYSTEM SHALL never store prompt text or response text in the ledger.
