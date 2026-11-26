/**
 * Property-based tests for price() and lookupRate().
 *
 * Properties from the spec (requirements 2.2–2.5):
 *  P1: price() ≥ 0 for all non-negative inputs.
 *  P2: price() is monotonic in inputTokens.
 *  P3: price() is monotonic in cachedInputTokens.
 *  P4: price() is monotonic in outputTokens.
 *  P5: price(zeroUsage, anyRate) === 0.
 *  P6: price() always returns an integer.
 *
 * Example-based tests:
 *  E1: Known calculation for gpt-4o — 1000 input + 500 cached + 200 output.
 *  E2: lookupRate returns exact entry when model exists.
 *  E3: lookupRate falls back to most expensive + sets priceEstimated=true.
 *  E4: lookupRate returns zero rate for local/mock.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { price, lookupRate } from "../src/pricing/price.js";
import type { RateEntry, RatesTable } from "../src/pricing/price.js";
import type { Usage } from "../src/providers/types.js";

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Non-negative integer token count (up to 2M for realistic values). */
const tokenCount = fc.integer({ min: 0, max: 2_000_000 });

/** Non-negative rate value in USD per 1M tokens (0 to 200 USD — above GPT-4 max). */
const rateValue = fc.float({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true });

const rateEntry = (): fc.Arbitrary<RateEntry> =>
  fc.record<RateEntry>({
    input: rateValue,
    cachedInput: rateValue,
    output: rateValue,
  });

const usage = (): fc.Arbitrary<Usage> =>
  fc.record<Usage>({
    inputTokens: tokenCount,
    cachedInputTokens: tokenCount,
    outputTokens: tokenCount,
  });

// ---------------------------------------------------------------------------
// P1: Non-negative
// ---------------------------------------------------------------------------
describe("price() – non-negative", () => {
  it("is always ≥ 0", () => {
    fc.assert(
      fc.property(usage(), rateEntry(), (u, r) => {
        expect(price(u, r)).toBeGreaterThanOrEqual(0);
      })
    );
  });
});

// ---------------------------------------------------------------------------
// P2–P4: Monotonic in each token dimension
// ---------------------------------------------------------------------------
describe("price() – monotonic in inputTokens", () => {
  it("price(a+Δ, r) ≥ price(a, r) when Δ ≥ 0", () => {
    fc.assert(
      fc.property(
        usage(),
        fc.integer({ min: 0, max: 1_000_000 }),
        rateEntry(),
        (u, delta, r) => {
          const base = price(u, r);
          const higher = price({ ...u, inputTokens: u.inputTokens + delta }, r);
          expect(higher).toBeGreaterThanOrEqual(base);
        }
      )
    );
  });
});

describe("price() – monotonic in cachedInputTokens", () => {
  it("price with more cached tokens ≥ price with fewer", () => {
    fc.assert(
      fc.property(
        usage(),
        fc.integer({ min: 0, max: 1_000_000 }),
        rateEntry(),
        (u, delta, r) => {
          const base = price(u, r);
          const higher = price({ ...u, cachedInputTokens: u.cachedInputTokens + delta }, r);
          expect(higher).toBeGreaterThanOrEqual(base);
        }
      )
    );
  });
});

describe("price() – monotonic in outputTokens", () => {
  it("price with more output tokens ≥ price with fewer", () => {
    fc.assert(
      fc.property(
        usage(),
        fc.integer({ min: 0, max: 1_000_000 }),
        rateEntry(),
        (u, delta, r) => {
          const base = price(u, r);
          const higher = price({ ...u, outputTokens: u.outputTokens + delta }, r);
          expect(higher).toBeGreaterThanOrEqual(base);
        }
      )
    );
  });
});

// ---------------------------------------------------------------------------
// P5: Zero usage → zero cost
// ---------------------------------------------------------------------------
describe("price() – zero usage", () => {
  it("returns 0 for any rate when all token counts are 0", () => {
    const zeroUsage: Usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
    fc.assert(
      fc.property(rateEntry(), (r) => {
        expect(price(zeroUsage, r)).toBe(0);
      })
    );
  });
});

// ---------------------------------------------------------------------------
// P6: Integer output
// ---------------------------------------------------------------------------
describe("price() – integer output", () => {
  it("always returns an integer", () => {
    fc.assert(
      fc.property(usage(), rateEntry(), (u, r) => {
        const result = price(u, r);
        expect(Number.isInteger(result)).toBe(true);
      })
    );
  });
});

// ---------------------------------------------------------------------------
// E1: Known calculation
// ---------------------------------------------------------------------------
describe("price() – example calculations", () => {
  it("prices 1000 input + 500 cached + 200 output at gpt-4o rates correctly", () => {
    // gpt-4o: input $2.50, cachedInput $1.25, output $10.00 per 1M tokens
    // All rates are µUSD/token numerically (they cancel with the per-1M divisor).
    // cost = round(1000 * 2.50 + 500 * 1.25 + 200 * 10.00)
    //      = round(2500 + 625 + 2000) = 5125 µUSD
    const gpt4oRates: RateEntry = { input: 2.50, cachedInput: 1.25, output: 10.00 };
    const u: Usage = { inputTokens: 1000, cachedInputTokens: 500, outputTokens: 200 };
    expect(price(u, gpt4oRates)).toBe(5125);
  });

  it("returns 0 for mock/local zero rates", () => {
    const zeroRate: RateEntry = { input: 0, cachedInput: 0, output: 0 };
    const u: Usage = { inputTokens: 100_000, cachedInputTokens: 0, outputTokens: 50_000 };
    expect(price(u, zeroRate)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// lookupRate tests
// ---------------------------------------------------------------------------
describe("lookupRate()", () => {
  const table: RatesTable = {
    _note: "test",
    _sources: {},
    "openai/gpt-4o": { input: 2.50, cachedInput: 1.25, output: 10.00 },
    "openai/gpt-4o-mini": { input: 0.15, cachedInput: 0.075, output: 0.60 },
    "openai/gpt-4": { input: 30.00, cachedInput: 15.00, output: 60.00 },
    "anthropic/claude-3-5-sonnet-20241022": { input: 3.00, cachedInput: 0.30, output: 15.00 },
    "mock/default": { input: 0, cachedInput: 0, output: 0 },
    "local/default": { input: 0, cachedInput: 0, output: 0 },
  };

  it("E2: returns exact rate and priceEstimated=false for known model", () => {
    const { rate, priceEstimated } = lookupRate("openai", "gpt-4o", table);
    expect(priceEstimated).toBe(false);
    expect(rate.input).toBe(2.50);
    expect(rate.output).toBe(10.00);
  });

  it("E3: falls back to most expensive model and sets priceEstimated=true for unknown model", () => {
    const { rate, priceEstimated } = lookupRate("openai", "gpt-5-ultra-hypothetical", table);
    expect(priceEstimated).toBe(true);
    // Most expensive openai model by output rate is gpt-4 at $60/M
    expect(rate.output).toBe(60.00);
  });

  it("E4: returns zero rate for local provider", () => {
    const { rate, priceEstimated } = lookupRate("local", "any-model", table);
    expect(priceEstimated).toBe(false);
    expect(rate.input).toBe(0);
    expect(rate.cachedInput).toBe(0);
    expect(rate.output).toBe(0);
  });

  it("E4: returns zero rate for mock provider", () => {
    const { rate, priceEstimated } = lookupRate("mock", "default", table);
    expect(priceEstimated).toBe(false);
    expect(rate.input).toBe(0);
    expect(rate.output).toBe(0);
  });

  it("returns priceEstimated=true and zero rate for a provider with no entries", () => {
    const { rate, priceEstimated } = lookupRate("unknown-provider", "some-model", table);
    expect(priceEstimated).toBe(true);
    expect(rate.input).toBe(0);
    expect(rate.output).toBe(0);
  });
});
