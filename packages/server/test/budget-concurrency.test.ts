/**
 * Concurrency test: 50 parallel mock calls against a tight budget.
 *
 * Runs against a real SQLite file, through two separate connections (two app
 * instances) to the same file. The mock provider is slowed down so that
 * reservations from many requests are open at the same time. The total allowed
 * spend must never exceed the limit.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.hoisted(() => {
  process.env["EXORCIST_MODE"] = "mock";
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openDb } from "../src/ledger/db.js";
import type { Db } from "../src/ledger/db.js";
import { createApp } from "../src/app.js";
import { mockProvider } from "../src/providers/mock.js";
import { estimateCost } from "../src/budget/estimate.js";
import { lookupRate } from "../src/pricing/price.js";
import ratesJson from "../src/pricing/rates.json" with { type: "json" };

const PARALLEL = 50;
const MESSAGES = [{ role: "user" as const, content: "Hello ghost!" }];
const MAX_TOKENS = 50;

/** Cost of one call. The mock provider returns exactly the estimated usage. */
const CALL_COST = estimateCost(
  { messages: MESSAGES, maxTokens: MAX_TOKENS },
  lookupRate("openai", "gpt-4o-mini", ratesJson).rate
);

let dir: string;
let dbA: Db;
let dbB: Db;
let apps: ReturnType<typeof createApp>["app"][];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "exorcist-conc-"));
  const file = join(dir, "exorcist.db");
  dbA = openDb(file);
  dbB = openDb(file);
  apps = [createApp(dbA).app, createApp(dbB).app];

  const original = mockProvider.chat.bind(mockProvider);
  vi.spyOn(mockProvider, "chat").mockImplementation(async (req) => {
    await new Promise((resolve) => setTimeout(resolve, 25));
    return original(req);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  dbA.close();
  dbB.close();
  rmSync(dir, { recursive: true, force: true });
});

function request(i: number, agentId: string, customerId: string) {
  const app = apps[i % apps.length]!;
  return app.request("/v1/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      provider: "openai",
      model: "gpt-4o-mini",
      messages: MESSAGES,
      maxTokens: MAX_TOKENS,
      agent_id: agentId,
      customer_id: customerId,
    }),
  });
}

function setBudget(scope: "agent" | "customer", id: string, limitMicro: number) {
  dbA.prepare("INSERT INTO budgets (scope, id, limit_micro, period) VALUES (?, ?, ?, 'total')").run(
    scope,
    id,
    limitMicro
  );
}

function sum(db: Db, sql: string): number {
  return (db.prepare(sql).get() as { n: number }).n;
}

describe("concurrent calls against one budget", () => {
  it("has a positive, integer per-call cost to test with", () => {
    expect(CALL_COST).toBeGreaterThan(0);
    expect(Number.isInteger(CALL_COST)).toBe(true);
  });

  it("50 parallel calls for one agent never exceed its limit", async () => {
    const allowedCalls = 10;
    const limit = CALL_COST * allowedCalls;
    setBudget("agent", "swarm", limit);

    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, (_, i) => request(i, "swarm", "cust"))
    );
    const statuses = responses.map((r) => r.status);
    const ok = statuses.filter((s) => s === 200).length;
    const refused = statuses.filter((s) => s === 402).length;

    expect(ok + refused).toBe(PARALLEL);
    expect(ok).toBe(allowedCalls);

    const spent = sum(dbA, "SELECT COALESCE(SUM(cost_micro), 0) AS n FROM calls");
    expect(spent).toBeLessThanOrEqual(limit);
    expect(spent).toBe(CALL_COST * allowedCalls);
    expect(sum(dbA, "SELECT COUNT(*) AS n FROM calls")).toBe(allowedCalls);
    expect(sum(dbA, "SELECT COUNT(*) AS n FROM reservations")).toBe(0);
    expect(
      (dbA.prepare("SELECT state FROM agents WHERE agent_id = 'swarm'").get() as { state: string })
        .state
    ).toBe("banished");
  });

  it("50 parallel calls across 5 agents never exceed a shared customer limit", async () => {
    const allowedCalls = 12;
    const limit = CALL_COST * allowedCalls;
    setBudget("customer", "shared-cust", limit);

    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, (_, i) => request(i, `agent-${i % 5}`, "shared-cust"))
    );
    const ok = responses.filter((r) => r.status === 200).length;
    const refused = responses.filter((r) => r.status === 402).length;

    expect(ok + refused).toBe(PARALLEL);
    expect(ok).toBe(allowedCalls);
    const spent = sum(dbA, "SELECT COALESCE(SUM(cost_micro), 0) AS n FROM calls");
    expect(spent).toBeLessThanOrEqual(limit);
    expect(sum(dbA, "SELECT COUNT(*) AS n FROM reservations")).toBe(0);
  });

  it("the tighter of an agent and a customer budget wins", async () => {
    setBudget("agent", "tight", CALL_COST * 3);
    setBudget("customer", "roomy", CALL_COST * 30);

    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, (_, i) => request(i, "tight", "roomy"))
    );
    expect(responses.filter((r) => r.status === 200)).toHaveLength(3);
    expect(sum(dbA, "SELECT COALESCE(SUM(cost_micro), 0) AS n FROM calls")).toBe(CALL_COST * 3);
  });

  it("a refused request never reaches the provider", async () => {
    setBudget("agent", "swarm", CALL_COST * 4);
    await Promise.all(Array.from({ length: PARALLEL }, (_, i) => request(i, "swarm", "cust")));
    expect(vi.mocked(mockProvider.chat)).toHaveBeenCalledTimes(4);
  });
});
