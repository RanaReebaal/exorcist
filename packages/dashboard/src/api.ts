/** REST client for the Exorcist server. Responses are validated with zod. */

import type { z } from "zod";
import { todayStartIso } from "./lib/glow";
import {
  agentStatusResponseSchema,
  agentsResponseSchema,
  apiErrorSchema,
  budgetsResponseSchema,
  putBudgetResponseSchema,
  spendResponseSchema,
} from "./schemas";
import type { AgentRecord, AgentStatus, Budget, Period, Scope } from "./schemas";

export class ApiError extends Error {}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function request<S extends z.ZodTypeAny>(
  path: string,
  schema: S,
  init?: RequestInit
): Promise<z.infer<S>> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError("Could not reach the Exorcist server.");
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }

  if (!res.ok) {
    const err = apiErrorSchema.safeParse(body);
    throw new ApiError(
      err.success ? err.data.error.message : `Server answered ${res.status} ${res.statusText}.`
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError("The server sent a response this dashboard does not understand.");
  }
  return parsed.data;
}

export interface Snapshot {
  agents: AgentRecord[];
  budgets: Budget[];
  customerToday: Record<string, number>;
}

/** GET /api/agents, /api/budgets and today's spend per customer. */
export async function loadSnapshot(): Promise<Snapshot> {
  const since = encodeURIComponent(todayStartIso());
  const [agents, budgets, spend] = await Promise.all([
    request("/api/agents", agentsResponseSchema),
    request("/api/budgets", budgetsResponseSchema),
    request(`/api/spend?group_by=customer&since=${since}`, spendResponseSchema),
  ]);
  const customerToday: Record<string, number> = {};
  for (const row of spend.rows) customerToday[row.group_key] = row.total_cost_micro;
  return { agents: agents.agents, budgets: budgets.budgets, customerToday };
}

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export async function banishAgent(agentId: string): Promise<AgentStatus> {
  const res = await request(
    `/api/agents/${encodeURIComponent(agentId)}/banish`,
    agentStatusResponseSchema,
    jsonInit("POST", {})
  );
  return res.agent;
}

export async function resurrectAgent(
  agentId: string,
  newLimitUsd: number | undefined
): Promise<AgentStatus> {
  const res = await request(
    `/api/agents/${encodeURIComponent(agentId)}/resurrect`,
    agentStatusResponseSchema,
    jsonInit("POST", newLimitUsd === undefined ? {} : { new_limit_usd: newLimitUsd })
  );
  return res.agent;
}

export interface BudgetInput {
  scope: Scope;
  id: string;
  limit_usd: number;
  period: Period;
}

export async function putBudget(input: BudgetInput): Promise<Budget> {
  const res = await request(
    `/api/budgets/${input.scope}/${encodeURIComponent(input.id)}`,
    putBudgetResponseSchema,
    jsonInit("PUT", { limit_usd: input.limit_usd, period: input.period })
  );
  return res.budget;
}
