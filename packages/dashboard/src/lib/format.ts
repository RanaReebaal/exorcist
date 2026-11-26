/** Display helpers. Amounts are integer micro-dollars (1 USD = 1,000,000). */

import type { BanishedPayload, Period } from "../schemas";

export const MAX_LIMIT_USD = 1_000_000_000;

const formatters = new Map<number, Intl.NumberFormat>();

function usdFormatter(digits: number): Intl.NumberFormat {
  let f = formatters.get(digits);
  if (f === undefined) {
    f = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    formatters.set(digits, f);
  }
  return f;
}

/**
 * USD with 4 decimals for normal amounts. Positive amounts below $0.0001 get 6
 * decimals so they never display as $0.0000. Amounts of $1,000 and up get 2.
 */
export function formatUsd(micro: number): string {
  const abs = Math.abs(micro);
  const digits = abs === 0 ? 4 : abs < 100 ? 6 : abs >= 1_000_000_000 ? 2 : 4;
  return usdFormatter(digits).format(micro / 1_000_000);
}

export function formatTokens(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export function formatPeriod(period: Period): string {
  switch (period) {
    case "day":
      return "per day";
    case "month":
      return "per month";
    case "total":
      return "in total";
  }
}

export function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour12: false });
}

export function formatPercent(ratio: number): string {
  // floor: 99.6% must not read as 100% while the agent is still allowed to call.
  return `${Math.floor(ratio * 100)}%`;
}

/** Human summary of why an agent was banished, in USD. */
export function describeBanish(p: BanishedPayload): string {
  if (p.budget === null) return p.reason;
  const inFlight = p.reserved_micro > 0 ? ` + in flight ${formatUsd(p.reserved_micro)}` : "";
  return (
    `${p.budget.scope} budget "${p.budget.id}" would be exceeded: ` +
    `spent ${formatUsd(p.spent_micro)}${inFlight} + this call's estimate ` +
    `${formatUsd(p.estimate_micro)} > limit ${formatUsd(p.budget.limit_micro)} ` +
    formatPeriod(p.budget.period)
  );
}

export type ParsedUsd = { ok: true; value: number } | { ok: false; message: string };

/** Parse a USD amount typed by a user: "5", "0.25", "$1.5". */
export function parseUsdInput(raw: string): ParsedUsd {
  const text = raw.trim().replace(/^\$/, "");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(text)) {
    return { ok: false, message: "Enter a USD amount such as 5 or 0.25." };
  }
  const value = Number(text);
  if (!Number.isFinite(value) || value > MAX_LIMIT_USD) {
    return { ok: false, message: "That amount is too large." };
  }
  return { ok: true, value };
}
