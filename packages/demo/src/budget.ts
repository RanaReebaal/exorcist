/**
 * Pure budget sizing for the demo. No I/O, so it can be unit tested.
 *
 * The server prices a call as round(inputTokens * input + outputTokens * output),
 * with rates in USD per 1M tokens (numerically, micro-USD per token), and its
 * guard estimates a call as ceil(chars / 4) input tokens plus `maxTokens`
 * output tokens. The rates below are copies of the entries in the server's
 * `rates.json` for the demo's default models; keep them in sync.
 */

export interface Rate {
  /** micro-USD per input token (== USD per 1M tokens). */
  input: number;
  /** micro-USD per output token (== USD per 1M tokens). */
  output: number;
}

export const RATES: Readonly<Record<string, Rate>> = {
  "openai/gpt-4o-mini": { input: 0.15, output: 0.6 },
  "anthropic/claude-3-haiku-20240307": { input: 0.25, output: 1.25 },
  "gemini/gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "local/default": { input: 0, output: 0 },
};

/** Used for a model missing from RATES. The server prices unknown models at the provider's priciest rate, so this is a rough stand-in. */
export const FALLBACK_RATE: Rate = { input: 3, output: 15 };

export function rateFor(provider: string, model: string): Rate {
  return RATES[`${provider}/${model}`] ?? FALLBACK_RATE;
}

/** Worst-case cost in micro-USD of one call, as the server's guard estimates it. */
export function callCostMicro(rate: Rate, prompt: string, maxTokens: number): number {
  const inputTokens = Math.ceil(prompt.length / 4);
  return Math.round(inputTokens * rate.input + maxTokens * rate.output);
}

/** How many calls a looping agent makes in `seconds` at one call per `intervalMs`. */
export function callsInWindow(seconds: number, intervalMs: number): number {
  return Math.max(1, Math.floor((seconds * 1000) / intervalMs));
}

/**
 * Limit for loopy-agent so it is banished after about `seconds` seconds:
 * what it has already spent (so reruns start fresh) plus the cost of the
 * calls it makes in that window.
 */
export function loopyLimitMicro(
  baselineMicro: number,
  callMicro: number,
  seconds: number,
  intervalMs: number
): number {
  return baselineMicro + callMicro * callsInWindow(seconds, intervalMs);
}

/** Limit that leaves `headroomMicro` above what has already been spent. */
export function headroomLimitMicro(baselineMicro: number, headroomMicro: number): number {
  return baselineMicro + headroomMicro;
}

export interface BudgetSetting {
  scope: "agent" | "customer";
  id: string;
  limitMicro: number;
  period: "day" | "month" | "total";
}

export interface PlanInput {
  /** All-time spend per agent id and customer id, micro-USD (0 when unknown). */
  agentSpent: ReadonlyMap<string, number>;
  customerSpent: ReadonlyMap<string, number>;
  agents: readonly { id: string; customerId: string }[];
  loopy: { id: string; callMicro: number; seconds: number; intervalMs: number };
  /** Daily headroom for the well-behaved agents and for customers. */
  agentHeadroomMicro: number;
  customerHeadroomMicro: number;
}

/**
 * Budgets for one demo run. Everything is relative to current all-time spend,
 * which is at least the spend in any period, so a rerun never starts already
 * over its limit.
 */
export function planBudgets(input: PlanInput): BudgetSetting[] {
  const settings: BudgetSetting[] = [];

  for (const agent of input.agents) {
    const baseline = input.agentSpent.get(agent.id) ?? 0;
    if (agent.id === input.loopy.id) {
      settings.push({
        scope: "agent",
        id: agent.id,
        // "total": the limit is measured against all-time spend, same as the baseline.
        period: "total",
        limitMicro: loopyLimitMicro(baseline, input.loopy.callMicro, input.loopy.seconds, input.loopy.intervalMs),
      });
    } else {
      settings.push({
        scope: "agent",
        id: agent.id,
        period: "day",
        limitMicro: headroomLimitMicro(baseline, input.agentHeadroomMicro),
      });
    }
  }

  const customers = [...new Set(input.agents.map((a) => a.customerId))];
  for (const customerId of customers) {
    settings.push({
      scope: "customer",
      id: customerId,
      period: "day",
      limitMicro: headroomLimitMicro(input.customerSpent.get(customerId) ?? 0, input.customerHeadroomMicro),
    });
  }
  return settings;
}
