# Tasks: Budget guard

- [x] 1. Migrations for `budgets`, `agents`, `reservations`, `events`
  - _Requirements: 1.1, 3.5_
- [x] 2. Pure `decide()`, with property-based tests (allow implies within limit, null budget always allows, monotonic in estimate)
  - _Requirements: 2.2, 2.5_
- [x] 3. Cost estimate before the call, reusing `price()`
  - _Requirements: 2.1_
- [x] 4. Transactional reserve and settle wired into `POST /v1/chat`, with stale-reservation cleanup
  - _Requirements: 2.3, 2.4_
- [x] 5. Concurrency test: 50 parallel mock calls against a tight budget; allowed total never exceeds the limit
  - _Requirements: 2.4_
- [x] 6. Banish state, `agent.banished` event, and refusal while banished
  - _Requirements: 3.1, 3.2_
- [x] 7. REST: `PUT /api/budgets/:scope/:id`, `GET /api/budgets`, `POST /api/agents/:id/banish`, `POST /api/agents/:id/resurrect`, `GET /api/agents`
  - _Requirements: 1.2, 3.3, 3.4_
- [x] 8. End-to-end mock test: loop until banished, resurrect, call again
  - _Requirements: 3.1–3.4_
