/**
 * Shared helpers for the real provider adapters.
 *
 * Error messages carry only the provider id and HTTP status, never the request
 * body, the prompt or the API key. The provider's own error text is not
 * included because it can echo parts of the prompt.
 */

import type { ProviderId } from "./types.js";

export class ProviderError extends Error {
  constructor(
    public readonly provider: ProviderId,
    message: string,
    public readonly providerStatus?: number
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export function requireEnv(provider: ProviderId, name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new ProviderError(provider, `${provider}: ${name} is not set. Add it to the environment or .env.`);
  }
  return value.trim();
}

/** POST JSON and return the parsed JSON body. Throws ProviderError on network, HTTP or parse failure. */
export async function postJson(
  provider: ProviderId,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs = 120_000
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.name : "unknown";
    throw new ProviderError(provider, `${provider}: request failed (${reason})`);
  }
  if (!res.ok) {
    throw new ProviderError(provider, `${provider}: HTTP ${res.status}`, res.status);
  }
  try {
    return (await res.json()) as unknown;
  } catch {
    throw new ProviderError(provider, `${provider}: response was not valid JSON`, res.status);
  }
}

export type Json = Record<string, unknown>;

export function asObject(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
}

/** Non-negative integer from an unknown value; 0 when missing or invalid. */
export function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}
