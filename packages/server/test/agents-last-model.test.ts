/**
 * GET /api/agents returns each agent's last provider and model from the
 * calls table, so the dashboard can show them for calls made before it loaded.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { openDb, insertCall } from "../src/ledger/db.js";
import type { Db } from "../src/ledger/db.js";
import { createApp } from "../src/app.js";
import { reserve } from "../src/budget/guard.js";

interface AgentJson {
  agent_id: string;
  last_provider: string | null;
  last_model: string | null;
}

let db: Db;
let app: ReturnType<typeof createApp>["app"];

beforeEach(() => {
  db = openDb(":memory:");
  app = createApp(db).app;
});

afterEach(() => {
  db.close();
});

function addCall(id: string, agent: string, ts: string, provider: string, model: string) {
  insertCall(db, {
    call_id: id,
    ts,
    agent_id: agent,
    customer_id: "ACME",
    provider,
    model,
    input_tokens: 1,
    cached_input_tokens: 0,
    output_tokens: 1,
    cost_micro: 1,
  });
}

async function agents(): Promise<AgentJson[]> {
  const json = (await (await app.request("/api/agents")).json()) as { agents: AgentJson[] };
  return json.agents;
}

describe("GET /api/agents last provider and model", () => {
  it("returns the most recent call's provider and model", async () => {
    reserve(db, { agentId: "a1", customerId: "ACME", estimateMicro: 0 });
    addCall("c1", "a1", "2026-11-26T10:00:00.000Z", "openai", "gpt-4o");
    addCall("c2", "a1", "2026-11-26T11:00:00.000Z", "gemini", "gemini-2.0-flash");
    addCall("c3", "a1", "2026-11-26T09:00:00.000Z", "mock", "default");

    const a1 = (await agents()).find((a) => a.agent_id === "a1");
    expect(a1?.last_provider).toBe("gemini");
    expect(a1?.last_model).toBe("gemini-2.0-flash");
  });

  it("returns null for an agent with no calls", async () => {
    // Banished by hand before any call: the agent row exists, the calls table has none.
    reserve(db, { agentId: "quiet", customerId: "ACME", estimateMicro: 0 });
    const quiet = (await agents()).find((a) => a.agent_id === "quiet");
    expect(quiet?.last_provider).toBeNull();
    expect(quiet?.last_model).toBeNull();
  });
});
