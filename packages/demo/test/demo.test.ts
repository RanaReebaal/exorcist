import { describe, it, expect, vi } from "vitest";

import {
  LOOPY_AGENT,
  LOOPY_INTERVAL_MS,
  MAX_CONSECUTIVE_FAILURES,
  RESEARCH_AGENT,
  SUPPORT_BOT,
  agentCallCostMicro,
  buildAgents,
  runAgent,
} from "../src/agents.js";
import type { FetchLike } from "../src/agents.js";
import { callCostMicro, callsInWindow, planBudgets, rateFor } from "../src/budget.js";
import { ConfigError, parseArgs, resolveBaseUrl, resolveModels } from "../src/config.js";

// ---------------------------------------------------------------------------
// Budget sizing
// ---------------------------------------------------------------------------

describe("callCostMicro", () => {
  it("matches the server's pricing: ceil(chars/4) input tokens + maxTokens output tokens", () => {
    // gpt-4o-mini: 0.15 in, 0.60 out per token. 8 chars = 2 tokens: 0.3 + 30 = 30.3 -> 30
    expect(callCostMicro(rateFor("openai", "gpt-4o-mini"), "12345678", 50)).toBe(30);
    // 9 chars = 3 tokens: 0.45 + 30 -> 30
    expect(callCostMicro(rateFor("openai", "gpt-4o-mini"), "123456789", 50)).toBe(30);
    // 400 chars = 100 tokens: 15 + 30 = 45
    expect(callCostMicro(rateFor("openai", "gpt-4o-mini"), "x".repeat(400), 50)).toBe(45);
  });

  it("is zero for local models", () => {
    expect(callCostMicro(rateFor("local", "default"), "x".repeat(400), 50)).toBe(0);
  });
});

describe("planBudgets", () => {
  const agents = buildAgents(
    [
      { provider: "openai", model: "gpt-4o-mini" },
      { provider: "openai", model: "gpt-4o-mini" },
      { provider: "openai", model: "gpt-4o-mini" },
    ],
    false
  );
  const loopy = agents.find((a) => a.id === LOOPY_AGENT)!;
  const callMicro = agentCallCostMicro(loopy);

  function plan(agentSpent: [string, number][] = [], customerSpent: [string, number][] = []) {
    return planBudgets({
      agentSpent: new Map(agentSpent),
      customerSpent: new Map(customerSpent),
      agents: agents.map((a) => ({ id: a.id, customerId: a.customerId })),
      loopy: { id: LOOPY_AGENT, callMicro, seconds: 40, intervalMs: LOOPY_INTERVAL_MS },
      agentHeadroomMicro: 1_000_000,
      customerHeadroomMicro: 500_000,
    });
  }

  it("sets a budget for each agent and each customer", () => {
    const p = plan();
    expect(p.map((b) => `${b.scope}:${b.id}`).sort()).toEqual([
      "agent:loopy-agent",
      "agent:research-agent",
      "agent:support-bot",
      "customer:ACME",
      "customer:Globex",
    ]);
  });

  it("gives loopy-agent a tiny total budget and the others a generous daily one", () => {
    const p = plan();
    const loopyBudget = p.find((b) => b.id === LOOPY_AGENT)!;
    expect(loopyBudget.period).toBe("total");
    expect(loopyBudget.limitMicro).toBe(callMicro * callsInWindow(40, LOOPY_INTERVAL_MS));
    expect(p.find((b) => b.id === SUPPORT_BOT)).toMatchObject({ period: "day", limitMicro: 1_000_000 });
    expect(p.find((b) => b.id === RESEARCH_AGENT)).toMatchObject({ period: "day", limitMicro: 1_000_000 });
    expect(p.find((b) => b.id === "ACME")).toMatchObject({ scope: "customer", limitMicro: 500_000 });
  });

  it("adds existing spend so a rerun starts fresh", () => {
    const p = plan([[LOOPY_AGENT, 5000], [SUPPORT_BOT, 200]], [["ACME", 7000]]);
    expect(p.find((b) => b.id === LOOPY_AGENT)!.limitMicro).toBe(5000 + callMicro * 80);
    expect(p.find((b) => b.id === SUPPORT_BOT)!.limitMicro).toBe(1_000_200);
    expect(p.find((b) => b.id === "ACME")!.limitMicro).toBe(507_000);
  });

  it("banishes loopy-agent after 30-60 seconds of calls, from any starting spend", () => {
    for (const baseline of [0, 1, 999, 5000, 123_456]) {
      const limit = plan([[LOOPY_AGENT, baseline]]).find((b) => b.id === LOOPY_AGENT)!.limitMicro;
      // Simulate the guard: refuse when spent + estimate > limit.
      let spent = baseline;
      let calls = 0;
      while (spent + callMicro <= limit) {
        spent += callMicro;
        calls++;
      }
      const seconds = (calls * LOOPY_INTERVAL_MS) / 1000;
      expect(seconds).toBeGreaterThanOrEqual(30);
      expect(seconds).toBeLessThanOrEqual(60);
    }
  });

  it("keeps support-bot and research-agent far from their limits over a long demo", () => {
    const support = agents.find((a) => a.id === SUPPORT_BOT)!;
    const research = agents.find((a) => a.id === RESEARCH_AGENT)!;
    // support-bot: 1 call per 3s for 2 hours; research-agent: <= 5 calls per ~10s for 2 hours.
    const supportSpend = agentCallCostMicro(support) * (2 * 3600) / 3;
    const researchSpend = agentCallCostMicro(research) * (2 * 3600 / 10) * 5;
    expect(supportSpend).toBeLessThan(1_000_000 / 4);
    expect(researchSpend).toBeLessThan(1_000_000 / 2);
  });
});

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

describe("parseArgs", () => {
  it("reads --real and flags unknown options", () => {
    expect(parseArgs([])).toEqual({ real: false, help: false, unknown: [] });
    expect(parseArgs(["--real"]).real).toBe(true);
    expect(parseArgs(["--wat"]).unknown).toEqual(["--wat"]);
  });
});

describe("resolveBaseUrl", () => {
  it("uses EXORCIST_URL, then PORT, then 8787", () => {
    expect(resolveBaseUrl({ EXORCIST_URL: "http://h:1/" })).toBe("http://h:1");
    expect(resolveBaseUrl({ PORT: "9000" })).toBe("http://localhost:9000");
    expect(resolveBaseUrl({})).toBe("http://localhost:8787");
    expect(() => resolveBaseUrl({ EXORCIST_URL: "nope" })).toThrow(ConfigError);
  });
});

describe("resolveModels", () => {
  it("uses one OpenAI-priced model in mock mode", () => {
    const m = resolveModels(false, {});
    expect(m.every((x) => x.provider === "openai" && x.model === "gpt-4o-mini")).toBe(true);
  });

  it("--real picks configured providers round robin with cheap defaults", () => {
    const m = resolveModels(true, { OPENAI_API_KEY: "k", GEMINI_API_KEY: "k" });
    expect(m.map((x) => x.provider)).toEqual(["openai", "gemini", "openai"]);
    expect(m[1]?.model).toBe("gemini-3.5-flash-lite");
  });

  it("--real honours model overrides and DEMO_PROVIDER", () => {
    const m = resolveModels(true, {
      OPENAI_API_KEY: "k",
      ANTHROPIC_API_KEY: "k",
      DEMO_PROVIDER: "anthropic",
      DEMO_ANTHROPIC_MODEL: "claude-x",
    });
    expect(m.every((x) => x.provider === "anthropic" && x.model === "claude-x")).toBe(true);
  });

  it("--real fails clearly without any provider", () => {
    expect(() => resolveModels(true, {})).toThrow(/at least one provider/);
    expect(() => resolveModels(true, { DEMO_PROVIDER: "gemini" })).toThrow(/GEMINI_API_KEY/);
    expect(() => resolveModels(true, { DEMO_PROVIDER: "bogus" })).toThrow(/not one of/);
  });
});

// ---------------------------------------------------------------------------
// runAgent
// ---------------------------------------------------------------------------

function loopyAgent() {
  const models = { provider: "openai", model: "gpt-4o-mini" };
  return buildAgents([models, models, models], false).find((a) => a.id === LOOPY_AGENT)!;
}

function chatOk(): Response {
  return new Response(JSON.stringify({ text: "hi", usage: {}, cost_usd: 0.000033, call_id: "c" }), { status: 200 });
}

function run(fetchMock: FetchLike) {
  const messages: string[] = [];
  const controller = new AbortController();
  const promise = runAgent(loopyAgent(), {
    baseUrl: "http://s",
    signal: controller.signal,
    log: (_id, m) => messages.push(m),
    fetch: fetchMock,
    sleep: async () => {},
  });
  return { promise, messages, controller };
}

describe("runAgent", () => {
  it("logs banished and stops on HTTP 402", async () => {
    let n = 0;
    const fetchMock = vi.fn<FetchLike>(async () => {
      n++;
      if (n <= 3) return chatOk();
      return new Response(
        JSON.stringify({ error: { code: "banished", message: 'Agent "loopy-agent" banished: over budget.' } }),
        { status: 402 }
      );
    });
    const { promise, messages } = run(fetchMock);
    const result = await promise;

    expect(result.outcome).toBe("banished");
    expect(result.calls).toBe(3);
    expect(result.spentMicro).toBe(99);
    expect(fetchMock).toHaveBeenCalledTimes(4); // it does not call again after the 402
    expect(messages.some((m) => m.startsWith("BANISHED: banished after 3 calls"))).toBe(true);
  });

  it("sends agent and customer ids and never logs the prompt", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => new Response("{}", { status: 402 }));
    const { promise, messages } = run(fetchMock);
    await promise;
    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(init!.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({ agent_id: "loopy-agent", customer_id: "ACME", provider: "openai", maxTokens: 50 });
    expect(messages.join("\n")).not.toContain("count from 1 to 100");
  });

  it("stops when the runner aborts it", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn<FetchLike>(async () => {
      controller.abort();
      return chatOk();
    });
    const result = await runAgent(loopyAgent(), {
      baseUrl: "http://s",
      signal: controller.signal,
      log: () => {},
      fetch: fetchMock,
      sleep: async () => {},
    });
    expect(result.outcome).toBe("stopped");
    expect(result.calls).toBe(1);
  });

  it("gives up after repeated server errors, with a hint about mock mode", async () => {
    const fetchMock = vi.fn<FetchLike>(
      async () => new Response(JSON.stringify({ error: { code: "provider_error", message: "no provider" } }), { status: 502 })
    );
    const { promise, messages } = run(fetchMock);
    const result = await promise;
    expect(result.outcome).toBe("failed");
    expect(fetchMock).toHaveBeenCalledTimes(MAX_CONSECUTIVE_FAILURES);
    expect(messages.some((m) => m.includes("EXORCIST_MODE=mock"))).toBe(true);
  });

  it("gives up when the server is unreachable", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => {
      throw new TypeError("fetch failed");
    });
    const { promise } = run(fetchMock);
    const result = await promise;
    expect(result.outcome).toBe("failed");
    expect(result.message).toBe("server unreachable");
  });

  it("stops on a rejected request (HTTP 400)", async () => {
    const fetchMock = vi.fn<FetchLike>(
      async () => new Response(JSON.stringify({ error: { code: "validation_error", message: "bad" } }), { status: 400 })
    );
    const { promise } = run(fetchMock);
    const result = await promise;
    expect(result.outcome).toBe("failed");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
