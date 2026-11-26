# Requirements: Budget guard (banish and resurrect)

## Introduction
Budgets are checked **before** a call is forwarded. A call that would break a budget is refused and the agent is banished. This is the heart of Exorcist.

## Requirements

### Requirement 1: Budgets
**User story:** As a team lead, I want hard budgets per agent and per customer, so that no agent can overspend.

**Acceptance criteria**
1. THE SYSTEM SHALL support budgets on scope `agent` or `customer`, each with `limit_micro` and a period of `day`, `month` or `total`.
2. THE SYSTEM SHALL expose `PUT /api/budgets/:scope/:id` to create or update a budget and `GET /api/budgets` to list budgets with current spend.
3. WHEN no budget exists for an agent or customer THE SYSTEM SHALL allow calls and only record them.

### Requirement 2: Pre-flight check
**User story:** As a team lead, I want a call blocked before the money is spent, not after.

**Acceptance criteria**
1. BEFORE forwarding a call THE SYSTEM SHALL estimate its worst-case cost as the price of (estimated input tokens + `maxTokens` output tokens), with `maxTokens` defaulting to 1024.
2. WHEN `spent + reserved + estimate > limit` for the agent's budget OR the customer's budget THE SYSTEM SHALL refuse with HTTP 402, code `banished`, and SHALL NOT call the provider.
3. WHEN the call is allowed THE SYSTEM SHALL reserve the estimate, and after the call SHALL replace the reservation with the actual cost (or release it on failure).
4. Concurrent calls for the same agent SHALL NOT together exceed the limit (reservations are taken atomically).
5. The decision SHALL be a pure function `decide(budgets, spent, reserved, estimate) -> { allow: boolean, reason }`.

### Requirement 3: Banish and resurrect
**User story:** As a team lead, I want a runaway agent stopped and clearly marked, and I want to bring it back on purpose.

**Acceptance criteria**
1. WHEN an agent is refused for budget THE SYSTEM SHALL set its state to `banished` and emit WebSocket event `agent.banished` with the agent, the budget hit and its spend.
2. WHILE an agent is `banished` THE SYSTEM SHALL refuse all its calls with 402, even if the budget would allow a small call.
3. WHEN `POST /api/agents/:id/banish` is called THE SYSTEM SHALL banish the agent manually.
4. WHEN `POST /api/agents/:id/resurrect` is called with an optional new limit THE SYSTEM SHALL set the agent to `active`, update the budget if given, and emit `agent.resurrected`.
5. THE SYSTEM SHALL record every banish and resurrect in an `events` table with a timestamp and reason.
