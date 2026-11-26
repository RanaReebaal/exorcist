/** Formatting helpers for tool output. Amounts arrive as integer micro-dollars. */

/** Micro-dollars as USD text: at least 2 decimals, up to 6, no float noise ("$0.0123", "$1.00"). */
export function formatUsd(micro: number): string {
  const sign = micro < 0 ? "-" : "";
  const abs = Math.abs(Math.round(micro));
  const dollars = Math.floor(abs / 1_000_000);
  const fraction = String(abs % 1_000_000).padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${sign}$${dollars}.${fraction}`;
}

/** Whole-number percent of `part` in `whole`, or undefined when `whole` is 0. */
export function percentOf(part: number, whole: number): number | undefined {
  return whole > 0 ? Math.round((part / whole) * 100) : undefined;
}

/** Human text for the optional `since` window. */
export function describeSince(since: string | undefined): string {
  return since === undefined ? "all time" : `since ${since}`;
}
