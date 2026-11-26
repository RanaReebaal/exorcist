export const BACKOFF_MIN_MS = 1_000;
export const BACKOFF_MAX_MS = 30_000;

/** Reconnect delay for the nth failed attempt (0-based): 1s, 2s, 4s ... capped at 30s. */
export function backoffDelay(attempt: number): number {
  const n = Math.max(0, Math.floor(attempt));
  // Cap the exponent so 2 ** n cannot overflow for absurd attempt counts.
  return Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.min(n, 20));
}
