/**
 * End-to-end mock test of the banish / resurrect cycle, through the HTTP app
 * and the WebSocket hub:
 *
 *   set a $0.001 budget -> call until 402 -> check agent.banished
 *   -> check later calls are refused -> resurrect -> call again.
 *
 * Runs in mock mode. Calls ask for provider "openai" so they are priced from
 * the rates table; EXORCIST_MODE=mock makes the mock provider answer them.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.hoisted(() => {
  process.env["EXORCIST_MODE"] = "mock";
});

import { openDb } from "../src/ledger/db.js";
import type { Db } from "../src/ledger/db.js";
import { createApp } from "../src/app.js";
import { hub } from "../src/ws.js";

interface WsMessage {
  event: string;
  payload: Record<string, unknown>;
}

const AGENT = "loopy-agent";
const CUSTOMER = "ACME";
const LIMIT_MICRO = 1000; // $0.001
const MAX_LOOP = 500;

let db: Db;
let app: ReturnType<typeof createApp>["app"];
let messages: WsMessage[];
const client = {
  readyState: 1,
  send(data: string) {
    messages.push(JSON.parse(data) as WsMessage);
  },
};

beforeEach(() => {
  db = openDb(":memory:");
  app = createApp(db).app;
  messages = [];
  hub.add(client);
});

afterEach(() => {
  hub.remove(client);
  db.close();
});

function call(content: string, maxTokens = 50) {
  return app.request("/v1/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      provider: "openai",
      model: "gpt-4o-mini",
      messages: [{ role: "user", content }],
      maxTokens,
      agent_id: AGENT,
      customer_id: CUSTOMER,
    }),
  });
}

function post(path: string, body?: unknown) {
  return app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function agentState(): Promise<string | undefined> {
  const json = (await (await app.request("/api/agents")).json()) as {
    agents: { agent_id: string; state: string }[];
  };
  return json.agents.find((a) => a.agent_id === AGENT)?.state;
}

describe("end to end (mock): loop until banished, resurrect, call again", () => {
  it("runs the full cycle", async () => {
    // 1. Budget of $0.001 on the agent.
    const put = await app.request(`/api/budgets/agent/${AGENT}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit_usd: 0.001, period: "total" }),
    });
    expect(put.status).toBe(200);

    // 2. Loop until the first 402.
    let allowed = 0;
    let refusal: Response | undefined;
    for (let i = 0; i < MAX_LOOP; i++) {
      const res = await call("Haunt the ledger again.");
      if (res.status === 402) {
        refusal = res;
        break;
      }
      expect(res.status).toBe(200);
      allowed++;
    }
    expect(refusal).toBeDefined();
    expect(allowed).toBeGreaterThan(1);

    const refusalJson = (await refusal!.json()) as { error: { code: string; message: string } };
    expect(refusalJson.error.code).toBe("banished");

    // 3. Spend never passed the limit, and nothing is left reserved.
    const spent = (
      db.prepare("SELECT SUM(cost_micro) AS n FROM calls").get() as { n: number }
    ).n;
    expect(spent).toBeLessThanOrEqual(LIMIT_MICRO);
    expect(spent).toBeGreaterThan(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM reservations").get()).toEqual({ n: 0 });
    // The refused call was not recorded.
    expect(db.prepare("SELECT COUNT(*) AS n FROM calls").get()).toEqual({ n: allowed });

    // 4. The agent.banished event carries the agent, the budget and the spend.
    const banished = messages.filter((m) => m.event === "agent.banished");
    expect(banished).toHaveLength(1);
    expect(banished[0]!.payload["agent_id"]).toBe(AGENT);
    expect(banished[0]!.payload["customer_id"]).toBe(CUSTOMER);
    expect(banished[0]!.payload["budget"]).toMatchObject({
      scope: "agent",
      id: AGENT,
      limit_micro: LIMIT_MICRO,
    });
    expect(banished[0]!.payload["spent_micro"]).toBe(spent);
    expect(await agentState()).toBe("banished");

    // 5. Later calls are refused, even a tiny one that the budget would allow.
    const remaining = LIMIT_MICRO - spent;
    expect(remaining).toBeGreaterThan(0);
    const tiny = await call("hi", 1);
    expect(tiny.status).toBe(402);
    expect(((await tiny.json()) as { error: { code: string } }).error.code).toBe("banished");
    expect(messages.filter((m) => m.event === "agent.banished")).toHaveLength(1);

    // 6. Resurrect with a larger limit.
    const res = await post(`/api/agents/${AGENT}/resurrect`, { new_limit_usd: 0.01 });
    expect(res.status).toBe(200);
    expect(await agentState()).toBe("active");
    const resurrected = messages.filter((m) => m.event === "agent.resurrected");
    expect(resurrected).toHaveLength(1);
    expect(resurrected[0]!.payload).toMatchObject({
      agent_id: AGENT,
      new_limit_micro: 10_000,
    });

    // 7. The next call passes.
    const again = await call("Haunt the ledger again.");
    expect(again.status).toBe(200);

    // 8. Both transitions are in the events table, in order.
    const events = db.prepare("SELECT type, agent_id FROM events ORDER BY id").all();
    expect(events).toEqual([
      { type: "banished", agent_id: AGENT },
      { type: "resurrected", agent_id: AGENT },
    ]);

    // 9. GET /api/budgets reflects the new limit and the current spend.
    const budgets = (await (await app.request("/api/budgets")).json()) as {
      budgets: { id: string; limit_micro: number; spent_micro: number }[];
    };
    const b = budgets.budgets.find((x) => x.id === AGENT);
    expect(b?.limit_micro).toBe(10_000);
    expect(b?.spent_micro).toBeGreaterThan(spent);
  });

  it("banishing and resurrecting by hand works without any budget", async () => {
    expect((await call("hello")).status).toBe(200);
    expect((await post(`/api/agents/${AGENT}/banish`)).status).toBe(200);
    expect((await call("hello")).status).toBe(402);
    expect((await post(`/api/agents/${AGENT}/resurrect`)).status).toBe(200);
    expect((await call("hello")).status).toBe(200);
    expect(messages.map((m) => m.event).filter((e) => e.startsWith("agent."))).toEqual([
      "agent.banished",
      "agent.resurrected",
    ]);
  });
});
