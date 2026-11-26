# Requirements: Séance dashboard

## Introduction
A live web dashboard where each agent appears as a ghost. Judges score Design at 20%, so this must feel finished, not like a prototype.

## Requirements

### Requirement 1: Live ghosts
**User story:** As a team lead, I want to see at a glance which agents are spending, so that I can spot a runaway agent immediately.

**Acceptance criteria**
1. WHEN the dashboard loads THE SYSTEM SHALL fetch `/api/agents`, `/api/budgets` and `/api/spend` and render one ghost card per agent.
2. WHEN a `call.recorded` event arrives THE SYSTEM SHALL update that agent's spend and glow within 1 second, without a page reload.
3. THE glow intensity SHALL equal spend / budget (clamped 0–1). An agent without a budget gets a neutral dim glow and a "no budget" label.
4. WHEN an agent reaches 80% of its budget THE SYSTEM SHALL flicker the ghost and show a "restless" label.

### Requirement 2: Banish and resurrect
**User story:** As a team lead, I want to see when an agent is stopped and bring it back.

**Acceptance criteria**
1. WHEN an `agent.banished` event arrives THE SYSTEM SHALL play the snuff animation, stamp "BANISHED" and show the reason and spend.
2. THE ghost card SHALL have a "Banish" button for active agents and a "Resurrect" button (with an optional new limit) for banished agents, calling the REST endpoints.
3. A side panel SHALL list the latest 20 events (banish, resurrect, budget changes) with times.

### Requirement 3: Customer ticker and budgets
**Acceptance criteria**
1. THE top bar SHALL show today's spend per customer in USD, updating live.
2. THE user SHALL be able to set or edit a budget for an agent or customer from the dashboard.

### Requirement 4: Quality
**Acceptance criteria**
1. The dashboard SHALL follow `.kiro/steering/haunted-ui.md` (contrast, reduced motion, real units).
2. The dashboard SHALL work at 375px phone width and on desktop.
3. WHEN the WebSocket disconnects THE SYSTEM SHALL show a "the spirits are silent, reconnecting" banner and reconnect with backoff.
