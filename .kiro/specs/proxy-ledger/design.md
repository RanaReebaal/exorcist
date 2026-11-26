# Design: Proxy and spend ledger

## Overview
`packages/server` is a Hono app. The request path is:

```
POST /v1/chat -> validate (zod) -> budget guard (see budget-guard spec) -> provider adapter -> price() -> ledger.insert() -> ws.broadcast("call.recorded") -> response
```

## Components

### `src/providers/`
- `types.ts`:
  ```ts
  export type ProviderId = "openai" | "anthropic" | "gemini" | "local" | "mock";
  export interface ChatRequest { model: string; messages: { role: "system" | "user" | "assistant"; content: string }[]; maxTokens?: number }
  export interface Usage { inputTokens: number; cachedInputTokens: number; outputTokens: number }
  export interface ChatResult { text: string; usage: Usage }
  export interface Provider { id: ProviderId; chat(req: ChatRequest): Promise<ChatResult> }
  ```
- One file per provider using `fetch` against the native REST APIs:
  - **openai:** Chat Completions; usage from `usage.prompt_tokens`, `usage.prompt_tokens_details.cached_tokens`, `usage.completion_tokens`.
  - **anthropic:** Messages API; usage from `usage.input_tokens`, `usage.cache_read_input_tokens`, `usage.output_tokens`.
  - **gemini:** `generateContent`; usage from `usageMetadata.promptTokenCount`, `cachedContentTokenCount`, and `candidatesTokenCount` plus `thoughtsTokenCount`.
  - **local:** OpenAI-compatible base URL from `LOCAL_BASE_URL`.
  - **mock:** deterministic. `inputTokens = ceil(chars/4)`, `outputTokens = 50`, and the text is a short spooky line.
- `registry.ts` maps id to provider, honouring `EXORCIST_MODE=mock`.

### `src/pricing/`
- `rates.json`: `{ "openai/<model>": { "input": n, "cachedInput": n, "output": n }, ... }` in USD per 1M tokens. Values are copied from each provider's public pricing page on the build day; the page URL and date go in a `_source` field.
- `price.ts`: `price(usage, rates): number` returns integer micro-dollars, computed as `round(input*inRate + cached*cachedRate + output*outRate)` where rates are micro-dollars per token. It is a pure function.

### `src/ledger/`
- `db.ts`: opens `data/exorcist.db` and runs migrations.
- Table `calls(call_id TEXT PK, ts TEXT, agent_id TEXT, customer_id TEXT, provider TEXT, model TEXT, input_tokens INT, cached_input_tokens INT, output_tokens INT, cost_micro INT, status TEXT, mocked INT, price_estimated INT)`.
- Indexes on `(agent_id, ts)` and `(customer_id, ts)`.
- `insertCall()` and `spendBy(groupBy, since)`.

### `src/ws.ts`
A WebSocket hub at `/ws`. `broadcast(event, payload)` sends JSON to all clients.

## Error handling
- 400: validation error.
- 402: banished (budget spec).
- 502: provider error, with `provider_status`.
- All errors are logged without prompt text.

## Testing
- Unit: each provider's usage mapping from recorded sample responses (fixtures).
- Property-based (fast-check):
  - `price` is ≥ 0.
  - `price` is monotonic in each token count.
  - `price` of zero usage is 0.
  - Integer output.
- Integration: `EXORCIST_MODE=mock`, then POST `/v1/chat` and check that the ledger row exists and the WS event fired.
- Real check (manual, recorded in KIRO_USAGE.md): one real call each to OpenAI, Anthropic, Gemini and local, with the cost compared to the provider's usage numbers.
