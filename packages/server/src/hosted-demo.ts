/**
 * Hosted demo mode (EXORCIST_HOSTED_DEMO=1), for a public mock-only deployment.
 *
 * The server runs the demo agents as a child process against itself and, every
 * RESET_INTERVAL_MS, stops them, deletes the demo's rows, tells open dashboards
 * to reload, and starts the agents again. A visitor therefore always sees agents
 * spending and loopy-agent getting banished within about a minute.
 *
 * Safety: this mode refuses to start unless EXORCIST_MODE=mock, and the child
 * gets a minimal environment with no provider keys and no --real flag.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Db } from "./ledger/db.js";
import { hub } from "./ws.js";

/** Demo agent and customer ids (kept in sync with packages/demo/src/agents.ts). */
export const DEMO_AGENT_IDS = ["support-bot", "research-agent", "loopy-agent"] as const;
export const DEMO_CUSTOMER_IDS = ["ACME", "Globex"] as const;

export const RESET_INTERVAL_MS = 5 * 60_000;

type Env = Readonly<Record<string, string | undefined>>;

export function isHostedDemo(env: Env): boolean {
  return env["EXORCIST_HOSTED_DEMO"] === "1";
}

/** Throws unless the process is in mock mode. Call before the server starts listening. */
export function assertMockMode(env: Env): void {
  if (env["EXORCIST_MODE"] !== "mock") {
    throw new Error(
      "EXORCIST_HOSTED_DEMO=1 requires EXORCIST_MODE=mock. The hosted demo never runs against real providers."
    );
  }
}

/**
 * Delete everything the demo created: calls, reservations, events, agent
 * state and budgets for the demo agents and customers. One transaction.
 */
export function resetDemoData(db: Db): void {
  const agents = [...DEMO_AGENT_IDS];
  const customers = [...DEMO_CUSTOMER_IDS];
  const aIn = agents.map(() => "?").join(", ");
  const cIn = customers.map(() => "?").join(", ");

  db.transaction(() => {
    db.prepare(`DELETE FROM calls WHERE agent_id IN (${aIn}) OR customer_id IN (${cIn})`).run(...agents, ...customers);
    db.prepare(`DELETE FROM reservations WHERE agent_id IN (${aIn}) OR customer_id IN (${cIn})`).run(...agents, ...customers);
    db.prepare(`DELETE FROM events WHERE agent_id IN (${aIn})`).run(...agents);
    db.prepare(`DELETE FROM agents WHERE agent_id IN (${aIn}) OR customer_id IN (${cIn})`).run(...agents, ...customers);
    db.prepare(`DELETE FROM budgets WHERE (scope = 'agent' AND id IN (${aIn})) OR (scope = 'customer' AND id IN (${cIn}))`).run(
      ...agents,
      ...customers
    );
  })();
}

/** Minimal child environment: no provider keys, mock mode, pointed at this server. */
export function demoChildEnv(env: Env, port: number): Record<string, string> {
  const out: Record<string, string> = {
    EXORCIST_MODE: "mock",
    EXORCIST_URL: `http://127.0.0.1:${port}`,
  };
  for (const key of ["PATH", "SystemRoot", "NODE_OPTIONS"]) {
    const value = env[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function log(message: string): void {
  console.info(`[hosted-demo] ${message}`);
}

/**
 * Start the reset loop. Returns a function that stops it and the child.
 * `port` is the port the server is listening on.
 */
export function startHostedDemo(db: Db, port: number, env: Env = process.env): () => void {
  assertMockMode(env);

  const runJs = fileURLToPath(new URL("../../demo/dist/run.js", import.meta.url));
  if (!existsSync(runJs)) {
    log(`demo agents not built (${runJs} missing); run \`npm run build -w packages/demo\`. Hosted demo disabled.`);
    return () => {};
  }

  const intervalMs = Number(env["EXORCIST_DEMO_RESET_MS"]) > 0 ? Number(env["EXORCIST_DEMO_RESET_MS"]) : RESET_INTERVAL_MS;
  let child: ChildProcess | null = null;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const stopChild = (): Promise<void> =>
    new Promise((resolve) => {
      const c = child;
      child = null;
      if (c === null || c.exitCode !== null || c.signalCode !== null) return resolve();
      const force = setTimeout(() => c.kill("SIGKILL"), 3000);
      c.once("exit", () => {
        clearTimeout(force);
        resolve();
      });
      c.kill("SIGTERM");
    });

  const cycle = async (): Promise<void> => {
    await stopChild();
    if (stopped) return;
    try {
      resetDemoData(db);
      // Dashboards reconnect and reload their snapshot when the socket closes.
      hub.closeAll();
      log("demo reset: agents resurrected, ACME and Globex spend cleared");
    } catch (err) {
      log(`reset failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const spawned = spawn(process.execPath, [runJs], {
      env: demoChildEnv(env, port),
      stdio: ["ignore", "inherit", "inherit"],
    });
    spawned.on("error", (err) => log(`could not start demo agents: ${err.message}`));
    spawned.on("exit", (code, signal) => log(`demo agents exited (code=${String(code)} signal=${String(signal)})`));
    child = spawned;
  };

  void cycle();
  timer = setInterval(() => void cycle(), intervalMs);

  return () => {
    stopped = true;
    if (timer !== undefined) clearInterval(timer);
    void stopChild();
  };
}
