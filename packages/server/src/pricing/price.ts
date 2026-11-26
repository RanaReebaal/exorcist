/**
 * Pure pricing function.
 *
 * Converts token usage + a rate entry into an integer cost in micro-dollars
 * (1 USD = 1,000,000 µUSD). Result is always non-negative and always an integer.
 *
 * Rate values in `rates.json` are USD per 1,000,000 tokens.
 * We convert them to µUSD per token:
 *   µUSD/token = rate_per_million * 1_000_000 µUSD/USD / 1_000_000 tokens
 *              = rate_per_million  (they cancel)
 * So: cost_µUSD = round(inputTokens * inputRate + cachedTokens * cachedRate + outputTokens * outputRate)
 * where all rates are µUSD per token (== USD per 1M tokens numerically).
 */

import type { Usage } from "../providers/types.js";

/** One row from rates.json (USD per 1M tokens). */
export interface RateEntry {
  input: number;
  cachedInput: number;
  output: number;
}

/**
 * The shape of the rates lookup.
 * Keys are `"provider/model"` strings.
 * Reserved keys `_note` and `_sources` are ignored.
 */
export type RatesTable = Record<string, RateEntry | unknown>;

/**
 * Compute the cost of a single call in integer micro-dollars.
 *
 * @param usage    Token counts from the provider response.
 * @param rates    A single RateEntry (input, cachedInput, output – USD/1M tokens).
 * @returns        Integer ≥ 0 representing the cost in µUSD.
 *
 * Properties guaranteed:
 *  - Result is always ≥ 0 (rates and token counts are non-negative).
 *  - Result is monotonic: increasing any token count never decreases the result.
 *  - Zero usage → zero cost.
 *  - Result is an integer (Math.round applied once at the end).
 */
export function price(usage: Usage, rates: RateEntry): number {
  // Guard: rates must be non-negative. The spec says mock/local are 0 — that's fine.
  const inputRate = Math.max(0, rates.input);
  const cachedRate = Math.max(0, rates.cachedInput);
  const outputRate = Math.max(0, rates.output);

  // Guard: token counts must be non-negative.
  const inputTokens = Math.max(0, usage.inputTokens);
  const cachedTokens = Math.max(0, usage.cachedInputTokens);
  const outputTokens = Math.max(0, usage.outputTokens);

  // USD per 1M tokens == µUSD per token (the factors of 1,000,000 cancel).
  const costMicroUsd =
    inputTokens * inputRate +
    cachedTokens * cachedRate +
    outputTokens * outputRate;

  return Math.round(costMicroUsd);
}

/**
 * Look up the rate for a specific provider/model from the rates table.
 *
 * Falls back to the most expensive model for that provider when the exact
 * model is missing, and sets `priceEstimated = true`.
 * Returns `{ rate, priceEstimated }`.
 *
 * Local and mock providers always return a zero rate.
 */
export function lookupRate(
  provider: string,
  model: string,
  table: RatesTable
): { rate: RateEntry; priceEstimated: boolean } {
  const ZERO_RATE: RateEntry = { input: 0, cachedInput: 0, output: 0 };

  // Local and mock are always free.
  if (provider === "local" || provider === "mock") {
    return { rate: ZERO_RATE, priceEstimated: false };
  }

  const exactKey = `${provider}/${model}`;
  const exact = table[exactKey];
  if (isRateEntry(exact)) {
    return { rate: exact, priceEstimated: false };
  }

  // Find the most expensive model for this provider (by output token price).
  const prefix = `${provider}/`;
  let bestKey: string | undefined;
  let bestOutput = -1;

  for (const key of Object.keys(table)) {
    if (!key.startsWith(prefix)) continue;
    const entry = table[key];
    if (!isRateEntry(entry)) continue;
    if (entry.output > bestOutput) {
      bestOutput = entry.output;
      bestKey = key;
    }
  }

  if (bestKey !== undefined) {
    const fallback = table[bestKey];
    if (isRateEntry(fallback)) {
      return { rate: fallback, priceEstimated: true };
    }
  }

  // No rates at all for this provider — price at zero and flag it.
  return { rate: ZERO_RATE, priceEstimated: true };
}

function isRateEntry(value: unknown): value is RateEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    "input" in value &&
    "cachedInput" in value &&
    "output" in value &&
    typeof (value as RateEntry).input === "number" &&
    typeof (value as RateEntry).cachedInput === "number" &&
    typeof (value as RateEntry).output === "number"
  );
}
