import { describe, expect, it } from "vitest";
import { MAX_EVENTS, initialState, reducer } from "../src/reducer";
import type { Action } from "../src/reducer";
import type { AgentRecord, Budget, ServerMessage } from "../src/schemas";
import type { SeanceState } from "../src/types";

const AT = "2026-11-26T12:00:00.000Z";

function agent(over: Partial<AgentRecord> = {}): AgentRecord {
  return {
    agent_id: "loopy-agent",
    customer_id: "ACME",
    state: "active",
    updated_at: AT,
    spent_micro: 0,
    call_count: 0,
    last_provider: null,
    last_model: null,
    ...over,
  };
}

function budget(over: Partial<Budget> = {}): Budget {
  return {
    scope: "agent",
    id: "loopy-agent",
    limit_micro: 1_000_000,
    period: "day",
    spent_micro: 0,
    reserved_micro: 0,
    ...over,
  };
}

function call(agentId: string, customerId: string, cost: number): ServerMessage {
  return {
    event: "call.recorded",
    payload: {
      call_id: `c-${cost}`,
      agent_id: agentId,
      customer_id: customerId,
      provider: "mock",
      model: "mock-1",
      usage: { inputTokens: 1200, outputTokens: 34, cachedInputTokens: 0 },
      cost_micro: cost,
    },
  };
}

function run(start: SeanceState, ...actions: Action[]): SeanceState {
  return actions.reduce(reducer, start);
}

function loaded(over: Partial<Extract<Action, { type: "loaded" }>> = {}): Action {
  return {
    type: "loaded",
    agents: [agent()],
    budgets: [budget()],
    customerToday: { ACME: 100 },
    ...over,
  };
}

function ev(message: ServerMessage): Action {
  return { type: "server-event", message, at: AT };
}

describe("reducer: loading", () => {
  it("replaces agents, budgets and customer spend and marks the state loaded", () => {
    const s = run(initialState, loaded());
    expect(s.loaded).toBe(true);
    expect(s.agents).toHaveLength(1);
    expect(s.budgets).toHaveLength(1);
    expect(s.customerToday).toEqual({ ACME: 100 });
    expect(s.agents[0]?.last_call).toBeNull();
  });

  it("keeps the last call and banish reason across a reload", () => {
    let s = run(initialState, loaded(), ev(call("loopy-agent", "ACME", 500)));
    s = run(
      s,
      ev({
        event: "agent.banished",
        payload: {
          agent_id: "loopy-agent",
          customer_id: "ACME",
          reason: "manual banish",
          budget: null,
          spent_micro: 500,
          reserved_micro: 0,
          estimate_micro: 0,
        },
      }),
      loaded({ agents: [agent({ state: "banished", spent_micro: 500, call_count: 1 })] })
    );
    expect(s.agents[0]?.last_call?.model).toBe("mock-1");
    expect(s.agents[0]?.banish?.summary).toBe("manual banish");
  });
});

describe("reducer: model known from REST", () => {
  it("shows the provider and model from the agents list before any WebSocket call", () => {
    const s = run(
      initialState,
      loaded({
        agents: [agent({ last_provider: "gemini", last_model: "gemini-2.0-flash", call_count: 3 })],
      })
    );
    expect(s.agents[0]?.last_model).toBe("gemini-2.0-flash");
    expect(s.agents[0]?.last_provider).toBe("gemini");
    expect(s.agents[0]?.last_call).toBeNull();
  });
});

describe("reducer: call.recorded", () => {
  it("adds the cost to the agent, its budget, the customer budget and today's customer spend", () => {
    const s = run(
      initialState,
      loaded({
        budgets: [budget(), budget({ scope: "customer", id: "ACME", limit_micro: 5_000_000 })],
      }),
      ev(call("loopy-agent", "ACME", 250_000))
    );
    const a = s.agents[0];
    expect(a?.spent_micro).toBe(250_000);
    expect(a?.call_count).toBe(1);
    expect(a?.last_call).toMatchObject({ input_tokens: 1200, output_tokens: 34, cost_micro: 250_000 });
    expect(s.budgets.find((b) => b.scope === "agent")?.spent_micro).toBe(250_000);
    expect(s.budgets.find((b) => b.scope === "customer")?.spent_micro).toBe(250_000);
    expect(s.customerToday["ACME"]).toBe(250_100);
  });

  it("creates an agent seen for the first time, without a budget", () => {
    const s = run(initialState, loaded({ agents: [], budgets: [] }), ev(call("new-agent", "Globex", 42)));
    expect(s.agents).toHaveLength(1);
    expect(s.agents[0]).toMatchObject({
      agent_id: "new-agent",
      customer_id: "Globex",
      state: "active",
      spent_micro: 42,
      call_count: 1,
    });
    expect(s.customerToday["Globex"]).toBe(42);
  });

  it("does not touch other agents' budgets and does not log an event", () => {
    const s = run(
      initialState,
      loaded({ budgets: [budget({ id: "other" })] }),
      ev(call("loopy-agent", "ACME", 10))
    );
    expect(s.budgets[0]?.spent_micro).toBe(0);
    expect(s.events).toHaveLength(0);
  });
});

describe("reducer: banish and resurrect", () => {
  const budgetBanish: ServerMessage = {
    event: "agent.banished",
    payload: {
      agent_id: "loopy-agent",
      customer_id: "ACME",
      reason: "agent_budget: ...",
      budget: { scope: "agent", id: "loopy-agent", limit_micro: 500, period: "day" },
      spent_micro: 480,
      reserved_micro: 0,
      estimate_micro: 100,
    },
  };

  it("marks the agent banished, stores the reason in USD and logs an event", () => {
    const s = run(initialState, loaded(), ev(budgetBanish));
    expect(s.agents[0]?.state).toBe("banished");
    expect(s.agents[0]?.banish?.spent_micro).toBe(480);
    expect(s.agents[0]?.banish?.summary).toContain("$0.0005");
    expect(s.agents[0]?.banish?.summary).toContain("per day");
    expect(s.events[0]).toMatchObject({ kind: "banished", agent_id: "loopy-agent", at: AT });
  });

  it("restores a resurrected agent and clears the banish info", () => {
    const s = run(
      initialState,
      loaded(),
      ev(budgetBanish),
      ev({
        event: "agent.resurrected",
        payload: { agent_id: "loopy-agent", customer_id: "ACME", reason: "manual resurrect", new_limit_micro: null },
      })
    );
    expect(s.agents[0]?.state).toBe("active");
    expect(s.agents[0]?.banish).toBeNull();
    expect(s.events.map((e) => e.kind)).toEqual(["resurrected", "banished"]);
  });

  it("applies a new limit to the existing budget and keeps its period", () => {
    const s = run(
      initialState,
      loaded({ budgets: [budget({ period: "month", spent_micro: 900_000 })] }),
      ev({
        event: "agent.resurrected",
        payload: { agent_id: "loopy-agent", customer_id: "ACME", reason: "manual resurrect", new_limit_micro: 2_000_000 },
      })
    );
    expect(s.budgets[0]).toMatchObject({ limit_micro: 2_000_000, period: "month", spent_micro: 900_000 });
    expect(s.events[0]?.message).toContain("$2.0000");
  });

  it("creates a total budget when the resurrected agent had none", () => {
    const s = run(
      initialState,
      loaded({ agents: [agent({ spent_micro: 700 })], budgets: [] }),
      ev({
        event: "agent.resurrected",
        payload: { agent_id: "loopy-agent", customer_id: "ACME", reason: "manual resurrect", new_limit_micro: 1_000_000 },
      })
    );
    expect(s.budgets).toEqual([
      { scope: "agent", id: "loopy-agent", limit_micro: 1_000_000, period: "total", spent_micro: 700, reserved_micro: 0 },
    ]);
  });

  it("describes a manual banish with the server's reason", () => {
    const s = run(
      initialState,
      loaded(),
      ev({
        event: "agent.banished",
        payload: {
          agent_id: "loopy-agent",
          customer_id: "ACME",
          reason: "manual banish",
          budget: null,
          spent_micro: 0,
          reserved_micro: 0,
          estimate_micro: 0,
        },
      })
    );
    expect(s.events[0]?.message).toBe("loopy-agent banished: manual banish");
  });
});

describe("reducer: REST sync and budgets", () => {
  it("agent-synced changes the state without logging an event", () => {
    const s = run(initialState, loaded(), {
      type: "agent-synced",
      agent: { agent_id: "loopy-agent", customer_id: "ACME", state: "banished", updated_at: AT },
    });
    expect(s.agents[0]?.state).toBe("banished");
    expect(s.events).toHaveLength(0);
  });

  it("agent-synced ignores unknown agents", () => {
    const s = run(initialState, loaded(), {
      type: "agent-synced",
      agent: { agent_id: "ghost", customer_id: "X", state: "banished", updated_at: AT },
    });
    expect(s.agents).toHaveLength(1);
  });

  it("budget-saved upserts the budget and logs an event", () => {
    const s = run(initialState, loaded(), {
      type: "budget-saved",
      budget: budget({ limit_micro: 3_000_000, period: "month" }),
      at: AT,
    });
    expect(s.budgets).toHaveLength(1);
    expect(s.budgets[0]).toMatchObject({ limit_micro: 3_000_000, period: "month" });
    expect(s.events[0]).toMatchObject({ kind: "budget", agent_id: "loopy-agent" });
    expect(s.events[0]?.message).toContain("$3.0000 per month");
  });

  it("budget-saved appends a budget for a customer and has no agent id", () => {
    const s = run(initialState, loaded(), {
      type: "budget-saved",
      budget: budget({ scope: "customer", id: "ACME", period: "total" }),
      at: AT,
    });
    expect(s.budgets).toHaveLength(2);
    expect(s.events[0]?.agent_id).toBeNull();
  });
});

describe("reducer: events and connection", () => {
  it("keeps only the latest 20 events, newest first, with increasing ids", () => {
    let s = run(initialState, loaded());
    for (let i = 0; i < 25; i++) {
      s = run(s, { type: "budget-saved", budget: budget({ limit_micro: 1_000_000 + i }), at: AT });
    }
    expect(s.events).toHaveLength(MAX_EVENTS);
    expect(s.events[0]?.id).toBe(25);
    expect(s.events[MAX_EVENTS - 1]?.id).toBe(6);
  });

  it("tracks the connection status", () => {
    const s = run(initialState, { type: "connection", status: "closed" });
    expect(s.connection).toBe("closed");
    expect(run(s, { type: "connection", status: "open" }).connection).toBe("open");
  });

  it("does not mutate the previous state", () => {
    const before = run(initialState, loaded());
    const snapshot = JSON.stringify(before);
    run(before, ev(call("loopy-agent", "ACME", 99)));
    expect(JSON.stringify(before)).toBe(snapshot);
  });
});
