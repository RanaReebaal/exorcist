/**
 * State of the séance: agents, budgets, today's spend per customer and the
 * event log. Pure, so event sequences can be unit tested.
 */

import { describeBanish, formatPeriod, formatUsd } from "./lib/format";
import type { AgentRecord, AgentStatus, Budget, ServerMessage } from "./schemas";
import type { AgentView, ConnectionStatus, SeanceEvent, SeanceState } from "./types";

export const MAX_EVENTS = 20;

export const initialState: SeanceState = {
  loaded: false,
  connection: "connecting",
  agents: [],
  budgets: [],
  customerToday: {},
  events: [],
  nextEventId: 1,
};

export type Action =
  | { type: "connection"; status: ConnectionStatus }
  | {
      type: "loaded";
      agents: AgentRecord[];
      budgets: Budget[];
      customerToday: Record<string, number>;
    }
  | { type: "server-event"; message: ServerMessage; at: string }
  /** A REST banish/resurrect succeeded: sync the state without logging an event. */
  | { type: "agent-synced"; agent: AgentStatus }
  | { type: "budget-saved"; budget: Budget; at: string };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function blankAgent(agentId: string, customerId: string, at: string): AgentView {
  return {
    agent_id: agentId,
    customer_id: customerId,
    state: "active",
    updated_at: at,
    spent_micro: 0,
    call_count: 0,
    last_provider: null,
    last_model: null,
    last_call: null,
    banish: null,
  };
}

/** Apply `fn` to the agent, creating it first when it is not known yet. */
function updateAgent(
  agents: AgentView[],
  agentId: string,
  customerId: string,
  at: string,
  fn: (a: AgentView) => AgentView
): AgentView[] {
  const known = agents.some((a) => a.agent_id === agentId);
  const base = known ? agents : [...agents, blankAgent(agentId, customerId, at)];
  return base.map((a) => (a.agent_id === agentId ? fn(a) : a));
}

function addSpend(budgets: Budget[], scope: Budget["scope"], id: string, cost: number): Budget[] {
  return budgets.map((b) =>
    b.scope === scope && b.id === id ? { ...b, spent_micro: b.spent_micro + cost } : b
  );
}

function upsertBudget(budgets: Budget[], next: Budget): Budget[] {
  const exists = budgets.some((b) => b.scope === next.scope && b.id === next.id);
  return exists
    ? budgets.map((b) => (b.scope === next.scope && b.id === next.id ? next : b))
    : [...budgets, next];
}

function withEvent(state: SeanceState, event: Omit<SeanceEvent, "id">): SeanceState {
  return {
    ...state,
    events: [{ ...event, id: state.nextEventId }, ...state.events].slice(0, MAX_EVENTS),
    nextEventId: state.nextEventId + 1,
  };
}

// ---------------------------------------------------------------------------
// Server events
// ---------------------------------------------------------------------------

function applyServerEvent(state: SeanceState, message: ServerMessage, at: string): SeanceState {
  switch (message.event) {
    case "call.recorded": {
      const p = message.payload;
      const agents = updateAgent(state.agents, p.agent_id, p.customer_id, at, (a) => ({
        ...a,
        customer_id: p.customer_id,
        spent_micro: a.spent_micro + p.cost_micro,
        call_count: a.call_count + 1,
        last_provider: p.provider,
        last_model: p.model,
        last_call: {
          provider: p.provider,
          model: p.model,
          input_tokens: p.usage.inputTokens,
          output_tokens: p.usage.outputTokens,
          cached_input_tokens: p.usage.cachedInputTokens,
          cost_micro: p.cost_micro,
        },
      }));
      const budgets = addSpend(
        addSpend(state.budgets, "agent", p.agent_id, p.cost_micro),
        "customer",
        p.customer_id,
        p.cost_micro
      );
      const customerToday = {
        ...state.customerToday,
        [p.customer_id]: (state.customerToday[p.customer_id] ?? 0) + p.cost_micro,
      };
      return { ...state, agents, budgets, customerToday };
    }

    case "agent.banished": {
      const p = message.payload;
      const summary = describeBanish(p);
      const agents = updateAgent(state.agents, p.agent_id, p.customer_id, at, (a) => ({
        ...a,
        customer_id: p.customer_id,
        state: "banished",
        updated_at: at,
        banish: { summary, spent_micro: p.spent_micro, at },
      }));
      return withEvent(
        { ...state, agents },
        { at, kind: "banished", agent_id: p.agent_id, message: `${p.agent_id} banished: ${summary}` }
      );
    }

    case "agent.resurrected": {
      const p = message.payload;
      let budgets = state.budgets;
      const agents = updateAgent(state.agents, p.agent_id, p.customer_id, at, (a) => ({
        ...a,
        customer_id: p.customer_id,
        state: "active",
        updated_at: at,
        banish: null,
      }));
      let text = `${p.agent_id} resurrected`;
      if (p.new_limit_micro !== null) {
        const limit = p.new_limit_micro;
        const existing = budgets.find((b) => b.scope === "agent" && b.id === p.agent_id);
        const spentAllTime = agents.find((a) => a.agent_id === p.agent_id)?.spent_micro ?? 0;
        // The server keeps an existing period; a new budget defaults to "total".
        budgets = upsertBudget(
          budgets,
          existing !== undefined
            ? { ...existing, limit_micro: limit }
            : {
                scope: "agent",
                id: p.agent_id,
                limit_micro: limit,
                period: "total",
                spent_micro: spentAllTime,
                reserved_micro: 0,
              }
        );
        text += ` with a new limit of ${formatUsd(limit)}`;
      }
      return withEvent(
        { ...state, agents, budgets },
        { at, kind: "resurrected", agent_id: p.agent_id, message: text }
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

export function reducer(state: SeanceState, action: Action): SeanceState {
  switch (action.type) {
    case "connection":
      return state.connection === action.status ? state : { ...state, connection: action.status };

    case "loaded": {
      // Keep what only the WebSocket knows (last call, banish reason) across reloads.
      const previous = new Map(state.agents.map((a) => [a.agent_id, a]));
      const agents: AgentView[] = action.agents.map((r) => {
        const prev = previous.get(r.agent_id);
        return {
          agent_id: r.agent_id,
          customer_id: r.customer_id,
          state: r.state,
          updated_at: r.updated_at,
          spent_micro: r.spent_micro,
          call_count: r.call_count,
          last_provider: r.last_provider ?? prev?.last_provider ?? null,
          last_model: r.last_model ?? prev?.last_model ?? null,
          last_call: prev?.last_call ?? null,
          banish: r.state === "banished" ? (prev?.banish ?? null) : null,
        };
      });
      return {
        ...state,
        loaded: true,
        agents,
        budgets: action.budgets,
        customerToday: action.customerToday,
      };
    }

    case "server-event":
      return applyServerEvent(state, action.message, action.at);

    case "agent-synced": {
      const s = action.agent;
      const known = state.agents.find((a) => a.agent_id === s.agent_id);
      if (known === undefined || known.state === s.state) return state;
      return {
        ...state,
        agents: state.agents.map((a) =>
          a.agent_id === s.agent_id
            ? {
                ...a,
                state: s.state,
                updated_at: s.updated_at,
                banish: s.state === "banished" ? a.banish : null,
              }
            : a
        ),
      };
    }

    case "budget-saved": {
      const b = action.budget;
      return withEvent(
        { ...state, budgets: upsertBudget(state.budgets, b) },
        {
          at: action.at,
          kind: "budget",
          agent_id: b.scope === "agent" ? b.id : null,
          message: `${b.scope} "${b.id}" budget set to ${formatUsd(b.limit_micro)} ${formatPeriod(b.period)}`,
        }
      );
    }
  }
}
