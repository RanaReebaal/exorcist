/**
 * Demo runner: `npm run demo` (mock) or `npm run demo -- --real`.
 *
 * 1. Waits for the Exorcist server.
 * 2. Sets budgets so loopy-agent is banished in about 40 seconds while
 *    support-bot and research-agent stay active. Budgets are sized from
 *    current spend, so running the demo again starts fresh.
 * 3. Resurrects the three agents (if a previous run banished them) and runs them.
 */

import { z } from "zod";

import { LOOPY_AGENT, LOOPY_INTERVAL_MS, agentCallCostMicro, buildAgents, runAgent } from "./agents.js";
import type { AgentResult } from "./agents.js";
import { planBudgets } from "./budget.js";
import { ConfigError, HELP, parseArgs, resolveBaseUrl, resolveModels } from "./config.js";

/** loopy-agent should be banished after about this many seconds. */
const TARGET_SECONDS = 40;
/** Daily headroom for the well-behaved agents and for each customer, micro-USD. */
const AGENT_HEADROOM_MICRO = 1_000_000;
const CUSTOMER_HEADROOM_MICRO = 500_000;
const SERVER_WAIT_MS = 60_000;

const spendReply = z.object({
  rows: z.array(z.object({ group_key: z.string(), total_cost_micro: z.number() })),
});

function log(agentId: string, message: string): void {
  const time = new Date().toLocaleTimeString("en-GB");
  console.log(`${time} [${agentId.padEnd(14)}] ${message}`);
}

async function api(baseUrl: string, method: "GET" | "PUT" | "POST", path: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function waitForServer(baseUrl: string, signal: AbortSignal): Promise<boolean> {
  const deadline = Date.now() + SERVER_WAIT_MS;
  let announced = false;
  while (!signal.aborted && Date.now() < deadline) {
    try {
      const res = await api(baseUrl, "GET", "/api/agents");
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    if (!announced) {
      log("demo", `waiting for the Exorcist server at ${baseUrl} ...`);
      announced = true;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

async function readSpend(baseUrl: string, groupBy: "agent" | "customer"): Promise<Map<string, number>> {
  const res = await api(baseUrl, "GET", `/api/spend?group_by=${groupBy}`);
  if (!res.ok) throw new Error(`GET /api/spend failed: HTTP ${res.status}`);
  const parsed = spendReply.parse(await res.json());
  return new Map(parsed.rows.map((r) => [r.group_key, r.total_cost_micro]));
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return 0;
  }
  if (args.unknown.length > 0) {
    console.error(`Unknown option(s): ${args.unknown.join(" ")}\n\n${HELP}`);
    return 2;
  }

  const baseUrl = resolveBaseUrl(process.env);
  const models = resolveModels(args.real, process.env);
  const agents = buildAgents(models, args.real);
  const loopy = agents.find((a) => a.id === LOOPY_AGENT);
  if (loopy === undefined) throw new Error("loopy-agent missing");

  const controller = new AbortController();
  process.once("SIGINT", () => {
    log("demo", "stopping ...");
    controller.abort();
  });

  log("demo", `${args.real ? "REAL providers" : "mock mode"}; server ${baseUrl}`);
  if (!(await waitForServer(baseUrl, controller.signal))) {
    if (controller.signal.aborted) return 0;
    console.error(`The Exorcist server did not answer at ${baseUrl}. Start it with \`npm run dev:mock\` or \`npm start\`.`);
    return 1;
  }

  // Budgets, sized from current spend so reruns start fresh.
  const [agentSpent, customerSpent] = await Promise.all([
    readSpend(baseUrl, "agent"),
    readSpend(baseUrl, "customer"),
  ]);
  const plan = planBudgets({
    agentSpent,
    customerSpent,
    agents: agents.map((a) => ({ id: a.id, customerId: a.customerId })),
    loopy: { id: LOOPY_AGENT, callMicro: agentCallCostMicro(loopy), seconds: TARGET_SECONDS, intervalMs: LOOPY_INTERVAL_MS },
    agentHeadroomMicro: AGENT_HEADROOM_MICRO,
    customerHeadroomMicro: CUSTOMER_HEADROOM_MICRO,
  });
  for (const b of plan) {
    const res = await api(baseUrl, "PUT", `/api/budgets/${b.scope}/${encodeURIComponent(b.id)}`, {
      limit_usd: b.limitMicro / 1_000_000,
      period: b.period,
    });
    if (!res.ok) throw new Error(`Setting the ${b.scope} budget for ${b.id} failed: HTTP ${res.status} ${await res.text()}`);
    log("demo", `budget ${b.scope} ${b.id}: $${(b.limitMicro / 1_000_000).toFixed(4)} ${b.period}`);
  }

  // A previous run may have banished them. 404 just means the agent is new.
  for (const a of agents) {
    const res = await api(baseUrl, "POST", `/api/agents/${encodeURIComponent(a.id)}/resurrect`, {});
    if (!res.ok && res.status !== 404) log("demo", `could not resurrect ${a.id}: HTTP ${res.status}`);
  }

  log("demo", `${LOOPY_AGENT} should be banished in about ${TARGET_SECONDS}s. Open http://localhost:5173 to watch.`);
  const results: AgentResult[] = await Promise.all(
    agents.map((a) => runAgent(a, { baseUrl, signal: controller.signal, log }))
  );

  for (const r of results) {
    log("demo", `${r.id}: ${r.outcome}, ${r.calls} calls, $${(r.spentMicro / 1_000_000).toFixed(4)}, ${(r.elapsedMs / 1000).toFixed(1)}s`);
  }
  return results.some((r) => r.outcome === "failed") ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(err instanceof ConfigError ? 2 : 1);
  }
);
