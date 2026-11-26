/**
 * Worst-case cost estimate computed before a call is forwarded.
 *
 * estimate = price({ ceil(chars / 4) input tokens, maxTokens output tokens })
 *
 * Pure: reuses price() from the pricing module.
 */

import { price } from "../pricing/price.js";
import type { RateEntry } from "../pricing/price.js";
import type { Message } from "../providers/types.js";

/** Output tokens assumed when the caller does not set maxTokens. */
export const DEFAULT_MAX_TOKENS = 1024;

/** Rough input token count: one token per 4 characters, rounded up. */
export function estimateInputTokens(messages: readonly Message[]): number {
  const chars = messages.reduce((sum, m) => sum + m.content.length, 0);
  return Math.ceil(chars / 4);
}

/** Worst-case cost in integer micro-dollars. */
export function estimateCost(
  req: { messages: readonly Message[]; maxTokens?: number | undefined },
  rate: RateEntry
): number {
  return price(
    {
      inputTokens: estimateInputTokens(req.messages),
      cachedInputTokens: 0,
      outputTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
    },
    rate
  );
}
