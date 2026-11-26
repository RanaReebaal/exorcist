/**
 * Wire formats of the Exorcist server (packages/server/src), validated with zod.
 * Unknown extra fields are stripped; amounts stay integer micro-dollars.
 */

import { z } from "zod";

export const scopeSchema = z.enum(["agent", "customer"]);
export const periodSchema = z.enum(["day", "month", "total"]);
export const agentStateSchema = z.enum(["active", "banished"]);

export type Scope = z.infer<typeof scopeSchema>;
export type Period = z.infer<typeof periodSchema>;
export type AgentState = z.infer<typeof agentStateSchema>;

// ---------------------------------------------------------------------------
// REST
// ---------------------------------------------------------------------------

/** A budget with its current period spend (GET /api/budgets, PUT response). */
export const budgetSchema = z.object({
  scope: scopeSchema,
  id: z.string(),
  limit_micro: z.number(),
  period: periodSchema,
  spent_micro: z.number(),
  reserved_micro: z.number(),
});
export type Budget = z.infer<typeof budgetSchema>;

export const agentSchema = z.object({
  agent_id: z.string(),
  customer_id: z.string(),
  state: agentStateSchema,
  updated_at: z.string(),
  spent_micro: z.number(),
  call_count: z.number(),
  /** Provider and model of the agent's latest call (null before its first call). */
  last_provider: z.string().nullable().default(null),
  last_model: z.string().nullable().default(null),
});
export type AgentRecord = z.infer<typeof agentSchema>;

export const agentsResponseSchema = z.object({ agents: z.array(agentSchema) });
export const budgetsResponseSchema = z.object({ budgets: z.array(budgetSchema) });

export const spendResponseSchema = z.object({
  rows: z.array(
    z.object({
      group_key: z.string(),
      total_cost_micro: z.number(),
      call_count: z.number(),
    })
  ),
});

export const putBudgetResponseSchema = z.object({ budget: budgetSchema });

/** POST banish / resurrect return the bare agent row. */
export const agentStatusResponseSchema = z.object({
  agent: z.object({
    agent_id: z.string(),
    customer_id: z.string(),
    state: agentStateSchema,
    updated_at: z.string(),
  }),
});
export type AgentStatus = z.infer<typeof agentStatusResponseSchema>["agent"];

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

// ---------------------------------------------------------------------------
// WebSocket: { event, payload }
// ---------------------------------------------------------------------------

const callRecorded = z.object({
  event: z.literal("call.recorded"),
  payload: z.object({
    call_id: z.string(),
    agent_id: z.string(),
    customer_id: z.string(),
    provider: z.string(),
    model: z.string(),
    usage: z.object({
      inputTokens: z.number(),
      outputTokens: z.number(),
      cachedInputTokens: z.number(),
    }),
    cost_micro: z.number(),
  }),
});

const agentBanished = z.object({
  event: z.literal("agent.banished"),
  payload: z.object({
    agent_id: z.string(),
    customer_id: z.string(),
    reason: z.string(),
    /** The budget that was hit, or null for a manual banish. */
    budget: z
      .object({
        scope: scopeSchema,
        id: z.string(),
        limit_micro: z.number(),
        period: periodSchema,
      })
      .nullable(),
    spent_micro: z.number(),
    reserved_micro: z.number(),
    estimate_micro: z.number(),
  }),
});

const agentResurrected = z.object({
  event: z.literal("agent.resurrected"),
  payload: z.object({
    agent_id: z.string(),
    customer_id: z.string(),
    reason: z.string(),
    new_limit_micro: z.number().nullable(),
  }),
});

export const serverMessageSchema = z.discriminatedUnion("event", [
  callRecorded,
  agentBanished,
  agentResurrected,
]);

export type ServerMessage = z.infer<typeof serverMessageSchema>;
export type BanishedPayload = z.infer<typeof agentBanished>["payload"];

/** Parse one WebSocket text frame. Returns null for bad JSON or unknown events. */
export function parseServerMessage(raw: string): ServerMessage | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = serverMessageSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}
