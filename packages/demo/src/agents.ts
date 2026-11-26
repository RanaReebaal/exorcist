/**
 * The three demo agents. Each is a plain async loop that calls POST /v1/chat
 * on the Exorcist proxy, tagged with its agent_id and customer_id.
 *
 *   support-bot     one call every 3 seconds
 *   research-agent  bursts of calls, then a pause
 *   loopy-agent     a retry loop that never stops (until it is banished)
 *
 * On HTTP 402 the agent logs "banished" and stops. Prompts are never logged,
 * only ids, model, token counts and cost.
 */

import { z } from "zod";

import { callCostMicro, rateFor } from "./budget.js";

export interface AgentDef {
  id: string;
  customerId: string;
  provider: string;
  model: string;
  maxTokens: number;
  prompt: string;
  /** Pause after call number `callIndex` (0-based), in milliseconds. */
  delayAfterMs(callIndex: number): number;
}

export interface ModelChoice {
  provider: string;
  model: string;
}

export const SUPPORT_BOT = "support-bot";
export const RESEARCH_AGENT = "research-agent";
export const LOOPY_AGENT = "loopy-agent";

export const CUSTOMER_ACME = "ACME";
export const CUSTOMER_GLOBEX = "Globex";

export const LOOPY_INTERVAL_MS = 500;
export const SUPPORT_INTERVAL_MS = 3000;
export const RESEARCH_BURST_SIZE = 5;
export const RESEARCH_BURST_GAP_MS = 400;

/** Mock mode: priced as OpenAI gpt-4o-mini; the server (EXORCIST_MODE=mock) answers with the mock provider. */
export const MOCK_MODEL: ModelChoice = { provider: "openai", model: "gpt-4o-mini" };

/** Output tokens the mock provider returns for every call. */
const MOCK_MAX_TOKENS = 50;
/** Real mode: short answers, so a real call is cheap and always fills the cap. */
const REAL_MAX_TOKENS = 32;

const SUPPORT_PROMPT =
  "You are a support assistant for ACME. A customer asks how to reset their password. Answer in two sentences.";
const RESEARCH_PROMPT =
  "Summarise the main arguments for and against remote work in a short paragraph, citing at least three distinct points " +
  "about productivity, hiring and team culture. Keep it neutral and concrete.";
const LOOPY_PROMPT = "The last step failed. Retry it and count from 1 to 100, one number per word.";

/**
 * Build the three agents.
 *
 * `models` has one entry per agent in the order support-bot, research-agent,
 * loopy-agent (mock mode passes MOCK_MODEL three times).
 */
export function buildAgents(models: readonly [ModelChoice, ModelChoice, ModelChoice], real: boolean): AgentDef[] {
  const maxTokens = real ? REAL_MAX_TOKENS : MOCK_MAX_TOKENS;
  return [
    {
      id: SUPPORT_BOT,
      customerId: CUSTOMER_ACME,
      ...models[0],
      maxTokens,
      prompt: SUPPORT_PROMPT,
      delayAfterMs: () => SUPPORT_INTERVAL_MS,
    },
    {
      id: RESEARCH_AGENT,
      customerId: CUSTOMER_GLOBEX,
      ...models[1],
      maxTokens,
      prompt: RESEARCH_PROMPT,
      delayAfterMs: (i) =>
        (i + 1) % RESEARCH_BURST_SIZE === 0
          ? 8000 + Math.floor(Math.random() * 7000)
          : RESEARCH_BURST_GAP_MS,
    },
    {
      id: LOOPY_AGENT,
      customerId: CUSTOMER_ACME,
      ...models[2],
      maxTokens,
      prompt: LOOPY_PROMPT,
      delayAfterMs: () => LOOPY_INTERVAL_MS,
    },
  ];
}

/** Worst-case cost in micro-USD of one call by this agent, as the server's guard estimates it. */
export function agentCallCostMicro(agent: AgentDef): number {
  return callCostMicro(rateFor(agent.provider, agent.model), agent.prompt, agent.maxTokens);
}

// ---------------------------------------------------------------------------
// Running an agent
// ---------------------------------------------------------------------------

export type AgentOutcome = "banished" | "stopped" | "failed";

export interface AgentResult {
  id: string;
  outcome: AgentOutcome;
  calls: number;
  spentMicro: number;
  elapsedMs: number;
  message: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface RunOptions {
  baseUrl: string;
  signal: AbortSignal;
  log: (agentId: string, message: string) => void;
  fetch?: FetchLike;
  /** Test hook; defaults to an abortable setTimeout. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}

const chatOk = z.object({ cost_usd: z.number() });
const errorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

/** Give up after this many failed calls in a row (server down, wrong mode). */
export const MAX_CONSECUTIVE_FAILURES = 8;
const RETRY_DELAY_MS = 2000;

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

export async function runAgent(agent: AgentDef, options: RunOptions): Promise<AgentResult> {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const sleep = options.sleep ?? abortableSleep;
  const now = options.now ?? Date.now;
  const { signal, log } = options;
  const started = now();

  let calls = 0;
  let spentMicro = 0;
  let failures = 0;

  const finish = (outcome: AgentOutcome, message: string): AgentResult => ({
    id: agent.id,
    outcome,
    calls,
    spentMicro,
    elapsedMs: now() - started,
    message,
  });

  const body = JSON.stringify({
    provider: agent.provider,
    model: agent.model,
    messages: [{ role: "user", content: agent.prompt }],
    maxTokens: agent.maxTokens,
    agent_id: agent.id,
    customer_id: agent.customerId,
  });

  log(agent.id, `starting for ${agent.customerId} (${agent.provider}/${agent.model})`);

  for (let attempt = 0; !signal.aborted; attempt++) {
    let res: Response;
    try {
      res = await doFetch(`${options.baseUrl}/v1/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal,
      });
    } catch (err) {
      if (signal.aborted) break;
      failures++;
      const reason = err instanceof Error ? err.message : String(err);
      log(agent.id, `cannot reach the server (${reason}); retrying`);
      if (failures >= MAX_CONSECUTIVE_FAILURES) {
        return finish("failed", "server unreachable");
      }
      await sleep(RETRY_DELAY_MS, signal);
      continue;
    }

    const text = await res.text().catch(() => "");
    let json: unknown;
    try {
      json = text === "" ? undefined : (JSON.parse(text) as unknown);
    } catch {
      json = undefined;
    }

    if (res.status === 402) {
      const parsed = errorBody.safeParse(json);
      const serverSaid = parsed.success ? parsed.data.error.message : "HTTP 402";
      const message = `banished after ${calls} call${calls === 1 ? "" : "s"} ($${(spentMicro / 1_000_000).toFixed(4)} spent). ${serverSaid}`;
      log(agent.id, `BANISHED: ${message} Stopping.`);
      return finish("banished", message);
    }

    if (!res.ok) {
      const parsed = errorBody.safeParse(json);
      const detail = parsed.success ? `${parsed.data.error.code}: ${parsed.data.error.message}` : `HTTP ${res.status}`;
      if (res.status >= 400 && res.status < 500) {
        log(agent.id, `request rejected (${detail}). Stopping.`);
        return finish("failed", detail);
      }
      failures++;
      log(
        agent.id,
        `call failed (${detail}); retrying` +
          (res.status === 502 ? ". Is the server running with EXORCIST_MODE=mock (or provider keys for --real)?" : "")
      );
      if (failures >= MAX_CONSECUTIVE_FAILURES) {
        return finish("failed", detail);
      }
      await sleep(RETRY_DELAY_MS, signal);
      continue;
    }

    failures = 0;
    const ok = chatOk.safeParse(json);
    const costMicro = ok.success ? Math.round(ok.data.cost_usd * 1_000_000) : 0;
    calls++;
    spentMicro += costMicro;
    if (calls === 1 || calls % 10 === 0) {
      log(agent.id, `call ${calls} ok, cost $${(costMicro / 1_000_000).toFixed(6)}, total $${(spentMicro / 1_000_000).toFixed(4)}`);
    }

    await sleep(agent.delayAfterMs(attempt), signal);
  }

  return finish("stopped", "stopped by the runner");
}
