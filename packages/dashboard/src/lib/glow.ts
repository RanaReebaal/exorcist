/** Glow and status rules. Pure so they can be unit tested. */

import type { AgentState } from "../schemas";

/** An agent at or above this share of its budget is "restless". */
export const RESTLESS_RATIO = 0.8;

/** spend / budget, clamped to 0..1. A zero limit counts as full once anything is spent. */
export function glowRatio(spentMicro: number, limitMicro: number): number {
  if (limitMicro <= 0) return spentMicro > 0 ? 1 : 0;
  return Math.min(1, Math.max(0, spentMicro / limitMicro));
}

/** Integer comparison, so exactly 80% counts without float rounding. */
export function isRestless(spentMicro: number, limitMicro: number): boolean {
  if (limitMicro <= 0) return spentMicro > 0;
  return spentMicro * 5 >= limitMicro * 4;
}

export type GhostStatus = "active" | "restless" | "banished";

export interface BudgetLike {
  limit_micro: number;
  spent_micro: number;
}

export function ghostStatus(state: AgentState, budget: BudgetLike | undefined): GhostStatus {
  if (state === "banished") return "banished";
  if (budget !== undefined && isRestless(budget.spent_micro, budget.limit_micro)) {
    return "restless";
  }
  return "active";
}

/** Local midnight as an ISO string, for "today" spend queries. */
export function todayStartIso(now: Date = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}
