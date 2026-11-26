import { describe, expect, it } from "vitest";

import { openDb, insertCall } from "../src/ledger/db.js";
import { migrateBudget, upsertBudget, banishAgent } from "../src/budget/guard.js";
import { assertMockMode, demoChildEnv, resetDemoData } from "../src/hosted-demo.js";

function call(id: string, agent: string, customer: string) {
  return {
    call_id: id,
    agent_id: agent,
    customer_id: customer,
    provider: "mock",
    model: "m",
    input_tokens: 1,
    cached_input_tokens: 0,
    output_tokens: 1,
    cost_micro: 10,
  };
}

describe("hosted demo", () => {
  it("refuses to start outside mock mode", () => {
    expect(() => assertMockMode({})).toThrow(/EXORCIST_MODE=mock/);
    expect(() => assertMockMode({ EXORCIST_MODE: "mock" })).not.toThrow();
  });

  it("gives the demo child no provider keys", () => {
    const env = demoChildEnv({ PATH: "/bin", OPENAI_API_KEY: "sk-x", ANTHROPIC_API_KEY: "k" }, 9000);
    expect(env).toEqual({ PATH: "/bin", EXORCIST_MODE: "mock", EXORCIST_URL: "http://127.0.0.1:9000" });
  });

  it("clears demo rows and leaves other customers alone", () => {
    const db = openDb(":memory:");
    migrateBudget(db);
    insertCall(db, call("1", "loopy-agent", "ACME"));
    insertCall(db, call("2", "research-agent", "Globex"));
    insertCall(db, call("3", "other-agent", "Initech"));
    upsertBudget(db, "agent", "loopy-agent", 1000, "total");
    upsertBudget(db, "customer", "Initech", 1000, "day");
    banishAgent(db, "loopy-agent", "test");

    resetDemoData(db);

    const calls = db.prepare("SELECT agent_id FROM calls").all();
    expect(calls).toEqual([{ agent_id: "other-agent" }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM agents WHERE agent_id = 'loopy-agent'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM events WHERE agent_id = 'loopy-agent'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT id FROM budgets").all()).toEqual([{ id: "Initech" }]);
  });
});
