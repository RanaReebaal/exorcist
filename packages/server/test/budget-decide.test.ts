/**
 * Tests for the pure budget logic: decide(), periodStart(), estimateCost().
 *
 * Property-based tests (fast-check) cover the invariants from the
 * budget-guard design: allow implies within limit, a null budget always
 * allows, and a larger estimate never turns a refusal into an allow.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";

import { decide, periodStart } from "../src/budget/decide.js";
import type { Budget, DecideInput } from "../src/budget/decide.js";
import {
  DEFAULT_MAX_TOKENS,
  estimateCost,
  estimateInputTokens,
} from "../src/budget/estimate.js";
import { price } from "../src/pricing/price.js";
import type { RateEntry } from "../src/pricing/price.js";

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

const amount = fc.integer({ min: 0, max: 10_000_000 });

const budgetArb: fc.Arbitrary<Budget> = fc.oneof(
  fc.constant(null),
  amount.map((limitMicro) => ({ limitMicro }))
);

const inputArb: fc.Arbitrary<DecideInput> = fc.record({
  agentBudget: budgetArb,
  customerBudget: budgetArb,
  agentSpent: amount,
  customerSpent: amount,
  agentReserved: amount,
  customerReserved: amount,
  estimate: amount,
});

function within(
  budget: Budget,
  spent: number,
  reserved: number,
  estimate: number
): boolean {
  return budget === null || spent + reserved + estimate <= budget.limitMicro;
}

// ---------------------------------------------------------------------------
// decide()
// ---------------------------------------------------------------------------

describe("decide() properties", () => {
  it("allow implies spent + reserved + estimate <= limit for every non-null budget", () => {
    fc.assert(
      fc.property(inputArb, (i) => {
        if (decide(i).allow) {
          expect(within(i.agentBudget, i.agentSpent, i.agentReserved, i.estimate)).toBe(true);
          expect(
            within(i.customerBudget, i.customerSpent, i.customerReserved, i.estimate)
          ).toBe(true);
        }
      })
    );
  });

  it("refusal implies some non-null budget is exceeded, and names it", () => {
    fc.assert(
      fc.property(inputArb, (i) => {
        const d = decide(i);
        if (!d.allow) {
          const agentOver = !within(i.agentBudget, i.agentSpent, i.agentReserved, i.estimate);
          const customerOver = !within(
            i.customerBudget,
            i.customerSpent,
            i.customerReserved,
            i.estimate
          );
          expect(agentOver || customerOver).toBe(true);
          expect(d.reason).toBe(agentOver ? "agent_budget" : "customer_budget");
        }
      })
    );
  });

  it("with null budgets it always allows, whatever the spend", () => {
    fc.assert(
      fc.property(inputArb, (i) => {
        expect(decide({ ...i, agentBudget: null, customerBudget: null })).toEqual({
          allow: true,
        });
      })
    );
  });

  it("a null budget on one side never refuses on that side", () => {
    fc.assert(
      fc.property(inputArb, (i) => {
        const d = decide({ ...i, agentBudget: null });
        if (!d.allow) expect(d.reason).toBe("customer_budget");
        const e = decide({ ...i, customerBudget: null });
        if (!e.allow) expect(e.reason).toBe("agent_budget");
      })
    );
  });

  it("is monotonic: a larger estimate never turns a refusal into an allow", () => {
    fc.assert(
      fc.property(inputArb, amount, (i, extra) => {
        if (!decide(i).allow) {
          expect(decide({ ...i, estimate: i.estimate + extra }).allow).toBe(false);
        }
      })
    );
  });

  it("is monotonic in spend and reservations too", () => {
    fc.assert(
      fc.property(inputArb, amount, amount, (i, a, b) => {
        if (!decide(i).allow) {
          const more = {
            ...i,
            agentSpent: i.agentSpent + a,
            customerReserved: i.customerReserved + b,
          };
          expect(decide(more).allow).toBe(false);
        }
      })
    );
  });
});

describe("decide() examples", () => {
  const base: DecideInput = {
    agentBudget: { limitMicro: 1000 },
    customerBudget: null,
    agentSpent: 0,
    customerSpent: 0,
    agentReserved: 0,
    customerReserved: 0,
    estimate: 0,
  };

  it("allows exactly at the limit and refuses one micro-dollar over", () => {
    expect(decide({ ...base, agentSpent: 900, estimate: 100 }).allow).toBe(true);
    expect(decide({ ...base, agentSpent: 900, estimate: 101 })).toEqual({
      allow: false,
      reason: "agent_budget",
    });
  });

  it("counts reservations against the limit", () => {
    expect(decide({ ...base, agentReserved: 950, estimate: 51 }).allow).toBe(false);
  });

  it("reports the customer budget when only it is exceeded", () => {
    expect(
      decide({
        ...base,
        customerBudget: { limitMicro: 10 },
        customerSpent: 10,
        estimate: 1,
      })
    ).toEqual({ allow: false, reason: "customer_budget" });
  });

  it("allows a zero-cost call on a fully spent budget", () => {
    expect(decide({ ...base, agentSpent: 1000, estimate: 0 }).allow).toBe(true);
  });

  it("refuses everything above zero on a zero limit", () => {
    expect(decide({ ...base, agentBudget: { limitMicro: 0 }, estimate: 1 }).allow).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// periodStart()
// ---------------------------------------------------------------------------

describe("periodStart()", () => {
  const now = new Date("2026-11-26T22:08:19.489Z");

  it("day starts at 00:00 UTC today", () => {
    expect(periodStart("day", now)).toBe("2026-11-26T00:00:00.000Z");
  });

  it("month starts on the 1st, 00:00 UTC", () => {
    expect(periodStart("month", now)).toBe("2026-11-01T00:00:00.000Z");
  });

  it("total starts at the epoch", () => {
    expect(periodStart("total", now)).toBe("1970-01-01T00:00:00.000Z");
  });

  it("uses UTC even near a day boundary", () => {
    expect(periodStart("day", new Date("2026-12-31T23:59:59.999Z"))).toBe(
      "2026-12-31T00:00:00.000Z"
    );
    expect(periodStart("month", new Date("2027-01-01T00:00:00.000Z"))).toBe(
      "2027-01-01T00:00:00.000Z"
    );
  });
});

// ---------------------------------------------------------------------------
// estimateCost()
// ---------------------------------------------------------------------------

describe("estimateCost()", () => {
  const rate: RateEntry = { input: 2.5, cachedInput: 1.25, output: 10 };

  it("estimates input tokens as ceil(chars / 4) across all messages", () => {
    expect(estimateInputTokens([{ role: "user", content: "12345" }])).toBe(2);
    expect(
      estimateInputTokens([
        { role: "system", content: "abcd" },
        { role: "user", content: "e" },
      ])
    ).toBe(2);
    expect(estimateInputTokens([{ role: "user", content: "" }])).toBe(0);
  });

  it("defaults maxTokens to 1024 output tokens", () => {
    const messages = [{ role: "user" as const, content: "abcdefgh" }];
    expect(DEFAULT_MAX_TOKENS).toBe(1024);
    expect(estimateCost({ messages }, rate)).toBe(
      price({ inputTokens: 2, cachedInputTokens: 0, outputTokens: 1024 }, rate)
    );
  });

  it("uses maxTokens when given", () => {
    const messages = [{ role: "user" as const, content: "abcdefgh" }];
    expect(estimateCost({ messages, maxTokens: 50 }, rate)).toBe(
      price({ inputTokens: 2, cachedInputTokens: 0, outputTokens: 50 }, rate)
    );
  });

  it("is zero for a free provider", () => {
    const free: RateEntry = { input: 0, cachedInput: 0, output: 0 };
    expect(estimateCost({ messages: [{ role: "user", content: "hi" }] }, free)).toBe(0);
  });

  it("never decreases when the prompt or maxTokens grows", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.string(),
        fc.integer({ min: 1, max: 4096 }),
        fc.integer({ min: 0, max: 4096 }),
        (a, b, maxTokens, extra) => {
          const small = estimateCost(
            { messages: [{ role: "user", content: a }], maxTokens },
            rate
          );
          const bigger = estimateCost(
            { messages: [{ role: "user", content: a + b }], maxTokens: maxTokens + extra },
            rate
          );
          expect(bigger).toBeGreaterThanOrEqual(small);
          expect(Number.isInteger(small)).toBe(true);
        }
      )
    );
  });
});
