/**
 * Tests for the budget guard: migrations, reserve and settle, stale
 * reservations, banish and resurrect, and the REST endpoints.
 *
 * Runs in mock mode. Calls use provider "openai" so they are priced from the
 * rates table while the mock provider answers (EXORCIST_MODE=mock routes every
 * call to the mock provider, but pricing still follows the requested provider).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.hoisted(() => {
  process.env["EXORCIST_MODE"] = "mock";
});

import { openDb } from "../src/ledger/db.js";
import type { Db } from "../src/ledger/db.js";
import { createApp } from "../src/app.js";
import { mockProvider } from "../src/providers/mock.js";
import {
  banishAgent,
  cleanupStaleReservations,
  getAgent,
  migrateBudget,
  reserve,
  resurrectAgent,
  settle,
  upsertBudget,
} from "../src/budget/guard.js";
import { hub } from "../src/ws.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface WsMessage {
  event: string;
  payload: Record<string, unknown>;
}

let db: Db;
let app: ReturnType<typeof createApp>["app"];
let wsMessages: WsMessage[];
const wsClient = {
  readyState: 1,
  send(data: string) {
    wsMessages.push(JSON.parse(data) as WsMessage);
  },
};

beforeEach(() => {
  db = openDb(":memory:");
  app = createApp(db).app;
  wsMessages = [];
  hub.add(wsClient);
});

afterEach(() => {
  hub.remove(wsClient);
  vi.restoreAllMocks();
  db.close();
});

function chatBody(overrides: Record<string, unknown> = {}) {
  return {
    provider: "openai",
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "Hello ghost!" }],
    maxTokens: 50,
    agent_id: "agent-1",
    customer_id: "cust-1",
    ...overrides,
  };
}

function post(path: string, body?: unknown, raw?: string) {
  return app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
}

function put(path: string, body: unknown, raw?: string) {
  return app.request(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: raw ?? JSON.stringify(body),
  });
}

function chat(overrides: Record<string, unknown> = {}) {
  return post("/v1/chat", chatBody(overrides));
}

interface ErrorBody {
  error: { code: string; message: string };
}

function count(table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

/** Micro-dollar cost of one default test call (estimate equals actual). */
async function oneCallCost(): Promise<number> {
  const res = await chat({ agent_id: "probe", customer_id: "probe-cust" });
  const json = (await res.json()) as { cost_usd: number };
  return Math.round(json.cost_usd * 1_000_000);
}

// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------

describe("migrations", () => {
  it("creates budgets, agents, reservations and events", () => {
    const names = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as { name: string }[]
    ).map((r) => r.name);
    for (const t of ["budgets", "agents", "reservations", "events", "calls"]) {
      expect(names).toContain(t);
    }
  });

  it("is idempotent", () => {
    expect(() => {
      migrateBudget(db);
      migrateBudget(db);
    }).not.toThrow();
  });

  it("rejects an invalid agent state", () => {
    expect(() =>
      db
        .prepare("INSERT INTO agents VALUES ('a', 'c', 'zombie', 'now')")
        .run()
    ).toThrow();
  });

  it("rejects an invalid budget period or scope", () => {
    expect(() =>
      db.prepare("INSERT INTO budgets VALUES ('agent', 'a', 1, 'week')").run()
    ).toThrow();
    expect(() =>
      db.prepare("INSERT INTO budgets VALUES ('team', 'a', 1, 'day')").run()
    ).toThrow();
  });
});

// ---------------------------------------------------------------------------
// reserve / settle
// ---------------------------------------------------------------------------

describe("reserve() and settle()", () => {
  it("allows and reserves when no budget exists, and creates the agent row", () => {
    const r = reserve(db, { agentId: "a", customerId: "c", estimateMicro: 500 });
    expect(r.ok).toBe(true);
    expect(count("reservations")).toBe(1);
    expect(getAgent(db, "a")?.state).toBe("active");
  });

  it("settle replaces the reservation with the ledger row in one step", () => {
    const r = reserve(db, { agentId: "a", customerId: "c", estimateMicro: 500 });
    if (!r.ok) throw new Error("expected ok");
    settle(db, r.resId, {
      call_id: "call-1",
      agent_id: "a",
      customer_id: "c",
      provider: "mock",
      model: "default",
      input_tokens: 1,
      cached_input_tokens: 0,
      output_tokens: 1,
      cost_micro: 420,
    });
    expect(count("reservations")).toBe(0);
    expect(count("calls")).toBe(1);
  });

  it("counts open reservations against the limit", () => {
    upsertBudget(db, "agent", "a", 1000, "total");
    const first = reserve(db, { agentId: "a", customerId: "c", estimateMicro: 600 });
    expect(first.ok).toBe(true);
    const second = reserve(db, { agentId: "a", customerId: "c", estimateMicro: 600 });
    expect(second).toMatchObject({ ok: false, kind: "budget", reason: "agent_budget" });
  });

  it("counts ledger spend against the limit", () => {
    upsertBudget(db, "agent", "a", 1000, "total");
    const r = reserve(db, { agentId: "a", customerId: "c", estimateMicro: 900 });
    if (!r.ok) throw new Error("expected ok");
    settle(db, r.resId, {
      call_id: "x",
      agent_id: "a",
      customer_id: "c",
      provider: "mock",
      model: "default",
      input_tokens: 0,
      cached_input_tokens: 0,
      output_tokens: 0,
      cost_micro: 900,
    });
    expect(reserve(db, { agentId: "a", customerId: "c", estimateMicro: 101 }).ok).toBe(false);
  });

  it("refusal banishes the agent and records one event row", () => {
    upsertBudget(db, "agent", "a", 100, "total");
    const r = reserve(db, { agentId: "a", customerId: "c", estimateMicro: 101 });
    expect(r.ok).toBe(false);
    expect(getAgent(db, "a")?.state).toBe("banished");
    const events = db.prepare("SELECT type, reason, ts FROM events").all() as {
      type: string;
      reason: string;
      ts: string;
    }[];
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("banished");
    expect(events[0]?.reason).toContain("agent_budget");
    expect(events[0]?.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(count("reservations")).toBe(0);
  });

  it("refuses all calls while banished, even a free one, without new events", () => {
    upsertBudget(db, "agent", "a", 100, "total");
    reserve(db, { agentId: "a", customerId: "c", estimateMicro: 101 });
    const again = reserve(db, { agentId: "a", customerId: "c", estimateMicro: 0 });
    expect(again).toMatchObject({ ok: false, kind: "already_banished" });
    expect(count("events")).toBe(1);
  });

  it("a customer budget refusal banishes the calling agent only", () => {
    upsertBudget(db, "customer", "c", 100, "total");
    const r = reserve(db, { agentId: "a", customerId: "c", estimateMicro: 101 });
    expect(r).toMatchObject({ ok: false, kind: "budget", reason: "customer_budget" });
    expect(getAgent(db, "a")?.state).toBe("banished");
    expect(reserve(db, { agentId: "other", customerId: "free-cust", estimateMicro: 101 }).ok).toBe(
      true
    );
  });

  it("customer budget is shared across that customer's agents", () => {
    upsertBudget(db, "customer", "c", 1000, "total");
    expect(reserve(db, { agentId: "a1", customerId: "c", estimateMicro: 600 }).ok).toBe(true);
    expect(reserve(db, { agentId: "a2", customerId: "c", estimateMicro: 600 }).ok).toBe(false);
  });

  it("day budget ignores spend from before today (UTC)", () => {
    upsertBudget(db, "agent", "a", 1000, "day");
    db.prepare(
      `INSERT INTO calls VALUES ('old', '2026-11-24T10:00:00.000Z', 'a', 'c', 'mock', 'default',
        0, 0, 0, 999999, 'ok', 1, 0)`
    ).run();
    const now = new Date("2026-11-26T12:00:00.000Z");
    expect(reserve(db, { agentId: "a", customerId: "c", estimateMicro: 1000, now }).ok).toBe(true);
  });

  it("month budget includes earlier days of the month but not last month", () => {
    upsertBudget(db, "agent", "a", 1000, "month");
    db.prepare(
      `INSERT INTO calls VALUES ('last-month', '2026-10-31T23:00:00.000Z', 'a', 'c', 'mock', 'default',
        0, 0, 0, 999999, 'ok', 1, 0)`
    ).run();
    db.prepare(
      `INSERT INTO calls VALUES ('this-month', '2026-11-02T10:00:00.000Z', 'a', 'c', 'mock', 'default',
        0, 0, 0, 600, 'ok', 1, 0)`
    ).run();
    const now = new Date("2026-11-26T12:00:00.000Z");
    expect(reserve(db, { agentId: "a", customerId: "c", estimateMicro: 400, now }).ok).toBe(true);
    expect(reserve(db, { agentId: "b", customerId: "c", estimateMicro: 1, now }).ok).toBe(true);
    upsertBudget(db, "agent", "b", 0, "month");
    expect(reserve(db, { agentId: "b", customerId: "c", estimateMicro: 1, now }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Stale reservations
// ---------------------------------------------------------------------------

describe("cleanupStaleReservations()", () => {
  const now = new Date("2026-11-26T12:00:00.000Z");

  function insertReservation(id: string, createdAt: string, amount = 500) {
    db.prepare(
      "INSERT INTO reservations (res_id, agent_id, customer_id, amount_micro, created_at) VALUES (?, 'a', 'c', ?, ?)"
    ).run(id, amount, createdAt);
  }

  it("removes reservations older than 5 minutes and keeps fresh ones", () => {
    insertReservation("stale", "2026-11-26T11:54:59.000Z");
    insertReservation("fresh", "2026-11-26T11:56:00.000Z");
    expect(cleanupStaleReservations(db, now)).toBe(1);
    const ids = (db.prepare("SELECT res_id FROM reservations").all() as { res_id: string }[]).map(
      (r) => r.res_id
    );
    expect(ids).toEqual(["fresh"]);
  });

  it("frees budget held by a leaked reservation", () => {
    upsertBudget(db, "agent", "a", 1000, "total");
    insertReservation("leaked", "2026-11-26T11:00:00.000Z", 1000);
    expect(reserve(db, { agentId: "a", customerId: "c", estimateMicro: 1, now }).ok).toBe(false);
    // The refusal banished "a". Reactivate it, sweep the leak, and retry.
    db.prepare("UPDATE agents SET state = 'active' WHERE agent_id = 'a'").run();
    cleanupStaleReservations(db, now);
    expect(reserve(db, { agentId: "a", customerId: "c", estimateMicro: 1, now }).ok).toBe(true);
  });

  it("runs once when the app is created", () => {
    const file = openDb(":memory:");
    migrateBudget(file);
    file
      .prepare(
        "INSERT INTO reservations VALUES ('old', 'a', 'c', 5, '2020-01-01T00:00:00.000Z')"
      )
      .run();
    createApp(file);
    expect((file.prepare("SELECT COUNT(*) AS n FROM reservations").get() as { n: number }).n).toBe(
      0
    );
    file.close();
  });
});

// ---------------------------------------------------------------------------
// POST /v1/chat with the guard
// ---------------------------------------------------------------------------

describe("POST /v1/chat with the guard", () => {
  it("passes through and records when there is no budget", async () => {
    const res = await chat();
    expect(res.status).toBe(200);
    expect(count("calls")).toBe(1);
    expect(count("reservations")).toBe(0);
  });

  it("returns 402 banished and does not call the provider when over budget", async () => {
    const spy = vi.spyOn(mockProvider, "chat");
    await put("/api/budgets/agent/agent-1", { limit_usd: 0, period: "total" });
    const res = await chat();
    expect(res.status).toBe(402);
    const json = (await res.json()) as ErrorBody;
    expect(json.error.code).toBe("banished");
    expect(json.error.message).toContain("agent-1");
    expect(spy).not.toHaveBeenCalled();
    expect(count("calls")).toBe(0);
    expect(count("reservations")).toBe(0);
  });

  it("estimates with maxTokens, defaulting to 1024", async () => {
    // gpt-4o-mini: 0.6 micro-USD per output token. 1024 tokens is about 614 micro-USD.
    await put("/api/budgets/agent/agent-1", { limit_usd: 0.0003, period: "total" });
    expect((await chat({ maxTokens: 50 })).status).toBe(200);
    await post("/api/agents/agent-1/resurrect");
    const { maxTokens: _omit, ...noMax } = chatBody();
    expect((await post("/v1/chat", noMax)).status).toBe(402);
  });

  it("emits agent.banished with the agent, the budget hit and its spend", async () => {
    await put("/api/budgets/agent/agent-1", { limit_usd: 0.00005, period: "total" });
    await chat();
    await chat();
    const banished = wsMessages.filter((m) => m.event === "agent.banished");
    expect(banished).toHaveLength(1);
    const p = banished[0]!.payload;
    expect(p["agent_id"]).toBe("agent-1");
    expect(p["customer_id"]).toBe("cust-1");
    expect(p["budget"]).toMatchObject({
      scope: "agent",
      id: "agent-1",
      limit_micro: 50,
      period: "total",
    });
    expect(p["spent_micro"]).toBe(30);
    expect(p["reason"]).toContain("agent_budget");
  });

  it("releases the reservation and records cost 0 when the provider fails", async () => {
    vi.spyOn(mockProvider, "chat").mockRejectedValueOnce(new Error("upstream down"));
    await put("/api/budgets/agent/agent-1", { limit_usd: 1, period: "total" });
    const res = await chat();
    expect(res.status).toBe(502);
    expect(count("reservations")).toBe(0);
    const row = db.prepare("SELECT cost_micro, status FROM calls").get() as {
      cost_micro: number;
      status: string;
    };
    expect(row).toEqual({ cost_micro: 0, status: "error" });
    // Agent is still usable.
    expect((await chat()).status).toBe(200);
  });

  it("a different customer on the same agent id is tracked", async () => {
    await chat({ customer_id: "cust-2" });
    expect(getAgent(db, "agent-1")?.customer_id).toBe("cust-2");
  });

  it("price is read from the requested provider even in mock mode", async () => {
    const cost = await oneCallCost();
    expect(cost).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// REST: budgets
// ---------------------------------------------------------------------------

describe("PUT /api/budgets/:scope/:id and GET /api/budgets", () => {
  it("creates a budget and lists it with current spend", async () => {
    const res = await put("/api/budgets/agent/agent-1", { limit_usd: 0.5, period: "day" });
    expect(res.status).toBe(200);
    const created = (await res.json()) as { budget: Record<string, unknown> };
    expect(created.budget).toMatchObject({
      scope: "agent",
      id: "agent-1",
      limit_micro: 500_000,
      limit_usd: 0.5,
      period: "day",
      spent_micro: 0,
    });

    await chat();
    const list = (await (await app.request("/api/budgets")).json()) as {
      budgets: { id: string; spent_micro: number; spent_usd: number }[];
    };
    expect(list.budgets).toHaveLength(1);
    expect(list.budgets[0]?.id).toBe("agent-1");
    expect(list.budgets[0]?.spent_micro).toBe(30);
    expect(list.budgets[0]?.spent_usd).toBeCloseTo(0.00003, 10);
  });

  it("updates an existing budget in place", async () => {
    await put("/api/budgets/customer/cust-1", { limit_usd: 1, period: "month" });
    await put("/api/budgets/customer/cust-1", { limit_usd: 2, period: "total" });
    const list = (await (await app.request("/api/budgets")).json()) as {
      budgets: { limit_micro: number; period: string }[];
    };
    expect(list.budgets).toEqual([expect.objectContaining({ limit_micro: 2_000_000, period: "total" })]);
  });

  it("stores the limit as integer micro-dollars", async () => {
    await put("/api/budgets/agent/a", { limit_usd: 0.1 + 0.2, period: "total" });
    const row = db.prepare("SELECT limit_micro FROM budgets").get() as { limit_micro: number };
    expect(row.limit_micro).toBe(300_000);
  });

  it.each([
    ["bad scope", "/api/budgets/team/x", { limit_usd: 1, period: "day" }],
    ["negative limit", "/api/budgets/agent/x", { limit_usd: -1, period: "day" }],
    ["missing limit", "/api/budgets/agent/x", { period: "day" }],
    ["string limit", "/api/budgets/agent/x", { limit_usd: "1", period: "day" }],
    ["bad period", "/api/budgets/agent/x", { limit_usd: 1, period: "week" }],
    ["missing period", "/api/budgets/agent/x", { limit_usd: 1 }],
    ["absurd limit", "/api/budgets/agent/x", { limit_usd: 1e18, period: "day" }],
  ])("returns 400 for %s", async (_name, path, body) => {
    const res = await put(path, body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as ErrorBody).error.code).toBe("validation_error");
    expect(count("budgets")).toBe(0);
  });

  it("returns 400 for invalid JSON", async () => {
    const res = await put("/api/budgets/agent/x", undefined, "{nope");
    expect(res.status).toBe(400);
    expect(((await res.json()) as ErrorBody).error.code).toBe("invalid_json");
  });

  it("GET /api/budgets is empty on a fresh database", async () => {
    const json = (await (await app.request("/api/budgets")).json()) as { budgets: unknown[] };
    expect(json.budgets).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// REST: agents, banish, resurrect
// ---------------------------------------------------------------------------

describe("agents REST", () => {
  it("GET /api/agents lists agents with state, spend and budget", async () => {
    await put("/api/budgets/agent/agent-1", { limit_usd: 1, period: "total" });
    await chat();
    await chat({ agent_id: "agent-2" });
    const json = (await (await app.request("/api/agents")).json()) as {
      agents: {
        agent_id: string;
        state: string;
        spent_micro: number;
        call_count: number;
        budget: { limit_micro: number } | null;
      }[];
    };
    expect(json.agents.map((a) => a.agent_id).sort()).toEqual(["agent-1", "agent-2"]);
    const a1 = json.agents.find((a) => a.agent_id === "agent-1");
    expect(a1).toMatchObject({ state: "active", spent_micro: 30, call_count: 1 });
    expect(a1?.budget?.limit_micro).toBe(1_000_000);
    expect(json.agents.find((a) => a.agent_id === "agent-2")?.budget).toBeNull();
  });

  it("banish marks the agent, refuses its calls and emits agent.banished", async () => {
    await chat();
    const res = await post("/api/agents/agent-1/banish", { reason: "looping" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { agent: { state: string } }).agent.state).toBe("banished");

    expect((await chat()).status).toBe(402);
    const ev = wsMessages.find((m) => m.event === "agent.banished");
    expect(ev?.payload["agent_id"]).toBe("agent-1");
    expect(ev?.payload["reason"]).toBe("looping");
    expect(ev?.payload["budget"]).toBeNull();

    const row = db.prepare("SELECT type, reason FROM events").get() as {
      type: string;
      reason: string;
    };
    expect(row).toEqual({ type: "banished", reason: "looping" });
  });

  it("banish accepts an empty body and defaults the reason", async () => {
    await chat();
    const res = await post("/api/agents/agent-1/banish");
    expect(res.status).toBe(200);
    const row = db.prepare("SELECT reason FROM events").get() as { reason: string };
    expect(row.reason).toBe("manual banish");
  });

  it("banish and resurrect return 404 for an unknown agent", async () => {
    for (const action of ["banish", "resurrect"]) {
      const res = await post(`/api/agents/ghost/${action}`);
      expect(res.status).toBe(404);
      expect(((await res.json()) as ErrorBody).error.code).toBe("agent_not_found");
    }
    expect(count("events")).toBe(0);
  });

  it("returns 400 for a malformed body", async () => {
    await chat();
    expect((await post("/api/agents/agent-1/banish", undefined, "{x")).status).toBe(400);
    expect((await post("/api/agents/agent-1/resurrect", undefined, "{x")).status).toBe(400);
    expect((await post("/api/agents/agent-1/resurrect", { new_limit_usd: -5 })).status).toBe(400);
    expect((await post("/api/agents/agent-1/resurrect", { new_limit_usd: "5" })).status).toBe(400);
  });

  it("resurrect without a limit reactivates the agent and emits agent.resurrected", async () => {
    await chat();
    banishAgent(db, "agent-1");
    wsMessages.length = 0;

    const res = await post("/api/agents/agent-1/resurrect");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { agent: { state: string } }).agent.state).toBe("active");
    expect((await chat()).status).toBe(200);

    const ev = wsMessages.find((m) => m.event === "agent.resurrected");
    expect(ev?.payload).toMatchObject({ agent_id: "agent-1", new_limit_micro: null });
    const types = (db.prepare("SELECT type FROM events ORDER BY id").all() as { type: string }[]).map(
      (e) => e.type
    );
    expect(types).toEqual(["banished", "resurrected"]);
  });

  it("resurrect with new_limit_usd updates the agent budget and keeps its period", async () => {
    await put("/api/budgets/agent/agent-1", { limit_usd: 0, period: "day" });
    expect((await chat()).status).toBe(402);

    const res = await post("/api/agents/agent-1/resurrect", { new_limit_usd: 1 });
    expect(res.status).toBe(200);
    const budget = db.prepare("SELECT limit_micro, period FROM budgets").get() as {
      limit_micro: number;
      period: string;
    };
    expect(budget).toEqual({ limit_micro: 1_000_000, period: "day" });
    expect((await chat()).status).toBe(200);
    const ev = wsMessages.find((m) => m.event === "agent.resurrected");
    expect(ev?.payload).toMatchObject({ new_limit_micro: 1_000_000, new_limit_usd: 1 });
  });

  it("resurrect with a limit creates a total budget when none exists", async () => {
    await chat();
    resurrectAgent(db, "agent-1", { newLimitMicro: 2_000_000 });
    const budget = db.prepare("SELECT scope, id, limit_micro, period FROM budgets").get();
    expect(budget).toEqual({ scope: "agent", id: "agent-1", limit_micro: 2_000_000, period: "total" });
  });

  it("an agent resurrected under an exhausted budget is banished again on its next call", async () => {
    await put("/api/budgets/agent/agent-1", { limit_usd: 0, period: "total" });
    await chat();
    await post("/api/agents/agent-1/resurrect");
    expect((await chat()).status).toBe(402);
    expect(count("events")).toBe(3);
  });
});
