# Design: Budget guard

Code lives in `packages/server/src/budget/` (`decide.ts`, `estimate.ts`, `guard.ts`, `routes.ts`).

## Data
- `budgets(scope TEXT, id TEXT, limit_micro INT, period TEXT, PRIMARY KEY(scope, id))`
- `agents(agent_id TEXT PK, customer_id TEXT, state TEXT CHECK(state IN ('active','banished')), updated_at TEXT)`. The row is created on first call.
- `reservations(res_id TEXT PK, agent_id TEXT, customer_id TEXT, amount_micro INT, created_at TEXT)`
- `events(id INTEGER PK, ts TEXT, agent_id TEXT, type TEXT, reason TEXT)`

## Flow inside `POST /v1/chat`
1. Upsert the agent row. If its state is `banished`, return 402 `banished` immediately.
2. Estimate the cost: `price({ inputTokens: ceil(chars/4), cachedInputTokens: 0, outputTokens: maxTokens ?? 1024 }, rates)`.
3. In **one SQLite transaction** (`BEGIN IMMEDIATE`):
   - read period spend for the agent and customer from `calls`;
   - read open reservations for both;
   - run `decide(...)`;
   - if allowed, insert the reservation.
4. If refused: set the agent to `banished`, insert an `events` row, broadcast `agent.banished`, and return 402.
5. Forward the call. Then, in a transaction, delete the reservation and insert the ledger row with the actual cost. On a provider error, delete the reservation and record cost 0.
6. Stale reservations older than 5 minutes are cleaned up at startup and every minute.

## `decide()`
```ts
type Budget = { limitMicro: number } | null;
decide({ agentBudget, customerBudget, agentSpent, customerSpent, agentReserved, customerReserved, estimate })
  -> { allow: true } | { allow: false, reason: "agent_budget" | "customer_budget" }
```
It is pure, so it can be tested in isolation.

## Period
- `day` = since 00:00 UTC today.
- `month` = since the 1st of this month, UTC.
- `total` = all time.

## Testing
Property-based (fast-check):
- If `decide` allows, then `spent + reserved + estimate <= limit` for every non-null budget.
- With a null budget, it always allows.
- Increasing the estimate never turns a refusal into an allow.
- Simulated concurrency: N parallel requests against one budget. The sum of allowed estimates never exceeds the limit (run against a real SQLite file).

Integration (mock mode): set an agent budget of $0.001, loop calls until 402, then check the `agent.banished` event and that later calls are refused. Resurrect, and check the next call passes.
