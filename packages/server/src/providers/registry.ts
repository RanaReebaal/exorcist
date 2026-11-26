/**
 * Provider registry.
 *
 * Returns the appropriate provider for a given ProviderId.
 * When EXORCIST_MODE=mock, every call is routed to the mock provider
 * regardless of which provider was requested.
 */

import type { Provider, ProviderId } from "./types.js";
import { mockProvider } from "./mock.js";
import { openaiProvider } from "./openai.js";
import { anthropicProvider } from "./anthropic.js";
import { geminiProvider } from "./gemini.js";
import { localProvider } from "./local.js";

/** Whether mock mode is active for this process. */
export const isMockMode = process.env["EXORCIST_MODE"] === "mock";

/**
 * Lazily-loaded map of real provider adapters.
 * Populated when first needed so the server starts without requiring
 * API keys to be set for providers that aren't used.
 *
 * Adapters read their API keys from the environment at call time, so
 * registering them needs no keys.
 */
const realProviders = new Map<ProviderId, Provider>([
  ["mock", mockProvider],
  ["openai", openaiProvider],
  ["anthropic", anthropicProvider],
  ["gemini", geminiProvider],
  ["local", localProvider],
]);

/**
 * Register a provider adapter. Called by each provider module during startup.
 */
export function registerProvider(provider: Provider): void {
  realProviders.set(provider.id, provider);
}

/**
 * Retrieve the provider to use for a request.
 *
 * If EXORCIST_MODE=mock, always returns the mock provider.
 * Otherwise looks up the real provider by id; throws if not registered.
 */
export function getProvider(id: ProviderId): Provider {
  if (isMockMode) {
    return mockProvider;
  }

  const provider = realProviders.get(id);
  if (provider === undefined) {
    throw new Error(
      `Provider "${id}" is not registered. ` +
        `Add its adapter or set EXORCIST_MODE=mock.`
    );
  }
  return provider;
}
