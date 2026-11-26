/**
 * Pure budget decision logic. No I/O, no clock, no database.
 *
 * All amounts are integer micro-dollars (1 USD = 1,000,000).
 */

export type Period = "day" | "month" | "total";

export const PERIODS: readonly Period[] = ["day", "month", "total"];

/** A budget limit, or null when no budget is configured. */
export type Budget = { limitMicro: number } | null;

export interface DecideInput {
  agentBudget: Budget;
  customerBudget: Budget;
  agentSpent: number;
  customerSpent: number;
  agentReserved: number;
  customerReserved: number;
  /** Worst-case cost of the call being considered. */
  estimate: number;
}

export type Decision =
  | { allow: true }
  | { allow: false; reason: "agent_budget" | "customer_budget" };

function exceeds(
  budget: Budget,
  spent: number,
  reserved: number,
  estimate: number
): boolean {
  return budget !== null && spent + reserved + estimate > budget.limitMicro;
}

/**
 * Decide whether a call may proceed.
 *
 * Refuses when `spent + reserved + estimate > limit` for the agent budget or
 * the customer budget. A null budget never refuses. When both budgets would be
 * exceeded, the agent budget is reported.
 */
export function decide(input: DecideInput): Decision {
  const { estimate } = input;
  if (exceeds(input.agentBudget, input.agentSpent, input.agentReserved, estimate)) {
    return { allow: false, reason: "agent_budget" };
  }
  if (
    exceeds(
      input.customerBudget,
      input.customerSpent,
      input.customerReserved,
      estimate
    )
  ) {
    return { allow: false, reason: "customer_budget" };
  }
  return { allow: true };
}

/**
 * Start of the accounting window for a period, as an ISO-8601 UTC string.
 *
 *  - day   = 00:00 UTC today
 *  - month = 00:00 UTC on the 1st of this month
 *  - total = the epoch (all time)
 */
export function periodStart(period: Period, now: Date): string {
  switch (period) {
    case "day":
      return new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
      ).toISOString();
    case "month":
      return new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
      ).toISOString();
    case "total":
      return "1970-01-01T00:00:00.000Z";
  }
}
