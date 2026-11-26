/**
 * Tool handler tests with a mocked fetch: no server, no network.
 */

import { describe, it, expect, vi } from "vitest";

import { ExorcistClient, normalizeBaseUrl } from "../src/client.js";
import type { FetchLike } from "../src/client.js";
import { formatUsd } from "../src/format.js";
import { tools } from "../src/tools.js";
import type { ToolResult } from "../src/tools.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Call = { url: string; method: string; body: unknown };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A client whose fetch answers from `routes` ("METHOD /path" -> response) and records calls. */
function setup(routes: Record<string, () => Response>) {
  const calls: Call[] = [];
  const fetchMock = vi.fn<FetchLike>(async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    calls.push({
      url: `${url.pathname}${url.search}`,
      method,
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    });
    const route = routes[`${method} ${url.pathname}`];
    if (route === undefined) return jsonResponse({ error: { code: "not_found", message: "no route" } }, 404);
    return route();
  });
  const client = new ExorcistClient({ baseUrl: "http://exorcist.test:8787/", fetch: fetchMock });
  return { client, calls, fetchMock };
}

function tool(name: string) {
  const found = tools.find((t) => t.name === name);
  if (found === undefined) throw new Error(`no tool ${name}`);
  return found;
}

function text(result: ToolResult): string {
  return result.content.map((c) => c.text).join("\n");
}

/** The JSON block that follows the summary. */
function jsonBlock(result: ToolResult): unknown {
  const match = /```json\n([\s\S]*)\n```/.exec(text(result));
  if (match?.[1] === undefined) throw new Error("no json block");
  return JSON.parse(match[1]) as unknown;
}

const LOOPY = {
  agent_id: "loopy-agent",
  customer_id: "ACME",
  state: "banished",
  updated_at: "2026-11-26T12:00:00.000Z",
  spent_micro: 12_300,
  call_count: 40,
  reserved_micro: 0,
  last_provider: "openai",
  last_model: "gpt-4o-mini",
  budget: {
    scope: "agent",
    id: "loopy-agent",
    limit_micro: 10_000,
    limit_usd: 0.01,
    period: "total",
    spent_micro: 12_300,
    reserved_micro: 0,
    remaining_micro: 0,
  },
};
const SUPPORT = {
  agent_id: "support-bot",
  customer_id: "ACME",
  state: "active",
  updated_at: "2026-11-26T12:00:00.000Z",
  spent_micro: 500,
  call_count: 5,
  reserved_micro: 0,
  last_provider: null,
  last_model: null,
  budget: null,
};
const RESEARCH = { ...SUPPORT, agent_id: "research-agent", customer_id: "Globex", spent_micro: 9_000 };

// ---------------------------------------------------------------------------
// formatUsd / client
// ---------------------------------------------------------------------------

describe("formatUsd", () => {
  it("prints exact USD text from integer micro-dollars", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(12_300)).toBe("$0.0123");
    expect(formatUsd(1_000_000)).toBe("$1.00");
    expect(formatUsd(38)).toBe("$0.000038");
    expect(formatUsd(2_500_000)).toBe("$2.50");
  });
});

describe("normalizeBaseUrl", () => {
  it("defaults, trims trailing slashes and rejects bad values", () => {
    expect(normalizeBaseUrl(undefined)).toBe("http://localhost:8787");
    expect(normalizeBaseUrl("http://host:1/")).toBe("http://host:1");
    expect(() => normalizeBaseUrl("not a url")).toThrow(/not a valid URL/);
    expect(() => normalizeBaseUrl("ftp://host")).toThrow(/http/);
  });
});

// ---------------------------------------------------------------------------
// who_is_haunting
// ---------------------------------------------------------------------------

describe("who_is_haunting", () => {
  const routes = {
    "GET /api/agents": () => jsonResponse({ agents: [SUPPORT, LOOPY, RESEARCH] }),
    "GET /api/spend": () =>
      jsonResponse({
        group_by: "agent",
        rows: [
          { group_key: "loopy-agent", total_cost_micro: 12_300, call_count: 40 },
          { group_key: "research-agent", total_cost_micro: 9_000, call_count: 3 },
          { group_key: "support-bot", total_cost_micro: 500, call_count: 5 },
        ],
      }),
  };

  it("ranks agents by spend and reports state and budget use in USD", async () => {
    const { client, calls } = setup(routes);
    const result = await tool("who_is_haunting").handler({}, client);

    expect(result.isError).toBeUndefined();
    const out = text(result);
    expect(out).toContain(
      "1. loopy-agent (ACME) is banished: $0.0123 spent all time; budget $0.01 in total, $0.0123 used (123%)."
    );
    expect(out.indexOf("research-agent")).toBeLessThan(out.indexOf("support-bot"));
    expect(out).toContain("support-bot (ACME) is active: $0.0005 spent all time; no budget set.");

    const json = jsonBlock(result) as { agents: { agent_id: string; rank: number }[] };
    expect(json.agents.map((a) => a.agent_id)).toEqual(["loopy-agent", "research-agent", "support-bot"]);
    expect(calls.map((c) => c.url).sort()).toEqual(["/api/agents", "/api/spend?group_by=agent"]);
  });

  it("filters by customer and passes since to the spend query", async () => {
    const { client, calls } = setup(routes);
    const result = await tool("who_is_haunting").handler(
      { customer_id: "ACME", since: "2026-11-26T00:00:00Z" },
      client
    );
    const out = text(result);
    expect(out).toContain("for ACME");
    expect(out).not.toContain("research-agent");
    expect(out).toContain("since 2026-11-26T00:00:00Z");
    expect(calls.some((c) => c.url === "/api/spend?group_by=agent&since=2026-11-26T00%3A00%3A00Z")).toBe(true);
  });

  it("says so when the customer has no agents", async () => {
    const { client } = setup(routes);
    const result = await tool("who_is_haunting").handler({ customer_id: "Nobody" }, client);
    expect(result.isError).toBeUndefined();
    expect(text(result)).toContain("No agents found for Nobody");
  });

  it("rejects a malformed since without calling the server", async () => {
    const { client, fetchMock } = setup(routes);
    const result = await tool("who_is_haunting").handler({ since: "yesterday" }, client);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Invalid input for who_is_haunting: since/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// spend_report
// ---------------------------------------------------------------------------

describe("spend_report", () => {
  it("totals spend by customer in USD", async () => {
    const { client, calls } = setup({
      "GET /api/spend": () =>
        jsonResponse({
          group_by: "customer",
          rows: [
            { group_key: "ACME", total_cost_micro: 12_800, call_count: 45 },
            { group_key: "Globex", total_cost_micro: 9_000, call_count: 3 },
          ],
        }),
    });
    const result = await tool("spend_report").handler({ group_by: "customer" }, client);
    const out = text(result);
    expect(out).toContain("Spend by customer all time: $0.0218 in 48 calls.");
    expect(out).toContain("- ACME: $0.0128 (45 calls)");
    expect(jsonBlock(result)).toMatchObject({
      total_usd: 0.0218,
      rows: [{ customer_id: "ACME", cost_usd: 0.0128, calls: 45 }, { customer_id: "Globex" }],
    });
    expect(calls[0]?.url).toBe("/api/spend?group_by=customer");
  });

  it("handles an empty ledger", async () => {
    const { client } = setup({ "GET /api/spend": () => jsonResponse({ group_by: "agent", rows: [] }) });
    const result = await tool("spend_report").handler({ group_by: "agent" }, client);
    expect(text(result)).toContain("$0.00 in 0 calls. No calls recorded.");
  });

  it("requires group_by", async () => {
    const { client } = setup({});
    const result = await tool("spend_report").handler({}, client);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("group_by");
  });
});

// ---------------------------------------------------------------------------
// banish_agent / resurrect_agent
// ---------------------------------------------------------------------------

describe("banish_agent", () => {
  it("posts the reason to the agent's banish endpoint", async () => {
    const { client, calls } = setup({
      "POST /api/agents/loopy-agent/banish": () =>
        jsonResponse({ agent: { agent_id: "loopy-agent", customer_id: "ACME", state: "banished", updated_at: "x" } }),
    });
    const result = await tool("banish_agent").handler({ agent_id: "loopy-agent", reason: "looping" }, client);
    expect(text(result)).toContain("loopy-agent (ACME) is now banished.");
    expect(text(result)).toContain("Reason: looping.");
    expect(calls[0]).toMatchObject({ method: "POST", url: "/api/agents/loopy-agent/banish", body: { reason: "looping" } });
  });

  it("encodes the agent id in the path", async () => {
    const { client, calls } = setup({});
    await tool("banish_agent").handler({ agent_id: "a/b c" }, client);
    expect(calls[0]?.url).toBe("/api/agents/a%2Fb%20c/banish");
  });

  it("returns the server's 404 as an error result", async () => {
    const { client } = setup({
      "POST /api/agents/ghost/banish": () =>
        jsonResponse({ error: { code: "agent_not_found", message: 'Agent "ghost" has not made any calls.' } }, 404),
    });
    const result = await tool("banish_agent").handler({ agent_id: "ghost" }, client);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Agent "ghost" has not made any calls.');
    expect(text(result)).toContain("agent_not_found");
  });

  it("rejects an empty agent_id", async () => {
    const { client, fetchMock } = setup({});
    const result = await tool("banish_agent").handler({ agent_id: "" }, client);
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("resurrect_agent", () => {
  const route = {
    "POST /api/agents/loopy-agent/resurrect": () =>
      jsonResponse({ agent: { agent_id: "loopy-agent", customer_id: "ACME", state: "active", updated_at: "x" } }),
  };

  it("sends new_limit_usd and reports the new limit", async () => {
    const { client, calls } = setup(route);
    const result = await tool("resurrect_agent").handler({ agent_id: "loopy-agent", new_limit_usd: 1 }, client);
    expect(text(result)).toContain("loopy-agent (ACME) is active again. Its budget limit is now $1.00.");
    expect(calls[0]?.body).toEqual({ new_limit_usd: 1 });
  });

  it("sends an empty body without a limit and warns the budget is unchanged", async () => {
    const { client, calls } = setup(route);
    const result = await tool("resurrect_agent").handler({ agent_id: "loopy-agent" }, client);
    expect(text(result)).toContain("budget is unchanged");
    expect(calls[0]?.body).toEqual({});
  });

  it("rejects a negative limit", async () => {
    const { client, fetchMock } = setup(route);
    const result = await tool("resurrect_agent").handler({ agent_id: "loopy-agent", new_limit_usd: -1 }, client);
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// set_budget
// ---------------------------------------------------------------------------

describe("set_budget", () => {
  it("puts the limit and period and summarises the result", async () => {
    const { client, calls } = setup({
      "PUT /api/budgets/customer/ACME": () =>
        jsonResponse({
          budget: {
            scope: "customer",
            id: "ACME",
            limit_micro: 500_000,
            limit_usd: 0.5,
            period: "day",
            spent_micro: 12_800,
            reserved_micro: 0,
            remaining_micro: 487_200,
          },
        }),
    });
    const result = await tool("set_budget").handler(
      { scope: "customer", id: "ACME", limit_usd: 0.5, period: "day" },
      client
    );
    expect(text(result)).toContain('Budget for customer "ACME" is now $0.50 per day. $0.0128 used so far, $0.4872 remaining.');
    expect(calls[0]).toMatchObject({
      method: "PUT",
      url: "/api/budgets/customer/ACME",
      body: { limit_usd: 0.5, period: "day" },
    });
  });

  it("rejects a bad scope or period", async () => {
    const { client, fetchMock } = setup({});
    const badScope = await tool("set_budget").handler({ scope: "team", id: "x", limit_usd: 1, period: "day" }, client);
    const badPeriod = await tool("set_budget").handler({ scope: "agent", id: "x", limit_usd: 1, period: "week" }, client);
    expect(badScope.isError).toBe(true);
    expect(badPeriod.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Failure handling
// ---------------------------------------------------------------------------

describe("when the Exorcist server is unreachable", () => {
  it("every tool returns a clear error result instead of throwing", async () => {
    const refused = new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:8787") });
    const fetchMock = vi.fn<FetchLike>(async () => {
      throw refused;
    });
    const client = new ExorcistClient({ baseUrl: "http://localhost:8787", fetch: fetchMock });

    const inputs: Record<string, unknown> = {
      who_is_haunting: {},
      spend_report: { group_by: "agent" },
      banish_agent: { agent_id: "loopy-agent" },
      resurrect_agent: { agent_id: "loopy-agent" },
      set_budget: { scope: "agent", id: "loopy-agent", limit_usd: 1, period: "day" },
    };
    for (const t of tools) {
      const result = await t.handler(inputs[t.name], client);
      expect(result.isError, t.name).toBe(true);
      expect(text(result), t.name).toContain("Cannot reach the Exorcist server at http://localhost:8787");
      expect(text(result), t.name).toContain("ECONNREFUSED");
    }
  });

  it("reports a timeout", async () => {
    const fetchMock = vi.fn<FetchLike>(async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    const client = new ExorcistClient({ baseUrl: "http://localhost:8787", fetch: fetchMock, timeoutMs: 2000 });
    const result = await tool("spend_report").handler({ group_by: "agent" }, client);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("did not answer within 2s");
  });
});

describe("unexpected server replies", () => {
  it("reports a non-JSON reply", async () => {
    const { client } = setup({ "GET /api/spend": () => new Response("<html>nope</html>", { status: 200 }) });
    const result = await tool("spend_report").handler({ group_by: "agent" }, client);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("not JSON");
  });

  it("reports a reply with the wrong shape", async () => {
    const { client } = setup({ "GET /api/spend": () => jsonResponse({ nothing: true }) });
    const result = await tool("spend_report").handler({ group_by: "agent" }, client);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("unexpected shape");
  });

  it("reports a 500 without an error body", async () => {
    const { client } = setup({ "GET /api/spend": () => new Response("", { status: 500 }) });
    const result = await tool("spend_report").handler({ group_by: "agent" }, client);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("HTTP 500");
  });
});
