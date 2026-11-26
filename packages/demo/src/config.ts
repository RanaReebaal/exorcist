/**
 * Demo configuration: command-line flags and, for `--real`, which providers
 * and cheap models to use. Pure functions over an env map, so they are testable.
 * API keys are only checked for presence, never read into logs.
 */

import { MOCK_MODEL } from "./agents.js";
import type { ModelChoice } from "./agents.js";

export interface DemoArgs {
  real: boolean;
  help: boolean;
  unknown: string[];
}

export function parseArgs(argv: readonly string[]): DemoArgs {
  const args: DemoArgs = { real: false, help: false, unknown: [] };
  for (const arg of argv) {
    if (arg === "--real") args.real = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else args.unknown.push(arg);
  }
  return args;
}

export const HELP = `Exorcist demo: three toy agents against the proxy.

Usage: npm run demo [-- --real]

  (default)  Mock mode. Needs the server running with EXORCIST_MODE=mock; no API keys.
  --real     Use real providers. Providers are picked from the server's env:
             OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, LOCAL_BASE_URL.

Env:
  EXORCIST_URL        Server URL (default http://localhost:8787, or PORT if set)
  DEMO_PROVIDER       --real: use only this provider (openai|anthropic|gemini|local)
  DEMO_OPENAI_MODEL, DEMO_ANTHROPIC_MODEL, DEMO_GEMINI_MODEL, DEMO_LOCAL_MODEL
                      --real: override the cheap default model of a provider
`;

/** Default cheap model per provider (all present in the server's rates table). */
export const DEFAULT_REAL_MODELS: Readonly<Record<string, string>> = {
  openai: "gpt-4o-mini",
  anthropic: "claude-3-haiku-20240307",
  gemini: "gemini-3.5-flash-lite",
  local: "default",
};

const PROVIDER_ENV: readonly { provider: string; keyVar: string; modelVar: string }[] = [
  { provider: "openai", keyVar: "OPENAI_API_KEY", modelVar: "DEMO_OPENAI_MODEL" },
  { provider: "anthropic", keyVar: "ANTHROPIC_API_KEY", modelVar: "DEMO_ANTHROPIC_MODEL" },
  { provider: "gemini", keyVar: "GEMINI_API_KEY", modelVar: "DEMO_GEMINI_MODEL" },
  { provider: "local", keyVar: "LOCAL_BASE_URL", modelVar: "DEMO_LOCAL_MODEL" },
];

export type Env = Readonly<Record<string, string | undefined>>;

export class ConfigError extends Error {}

export function resolveBaseUrl(env: Env): string {
  const raw = (env["EXORCIST_URL"] ?? "").trim() || `http://localhost:${env["PORT"] || "8787"}`;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("protocol");
  } catch {
    throw new ConfigError(`EXORCIST_URL is not a valid http(s) URL: "${raw}".`);
  }
  return raw.replace(/\/+$/, "");
}

/**
 * Models for [support-bot, research-agent, loopy-agent].
 *
 * Mock mode: the same priced-as-OpenAI model for all three. Real mode: the
 * providers that are configured (or just DEMO_PROVIDER), assigned round robin,
 * each with its cheap default model unless overridden by env.
 */
export function resolveModels(real: boolean, env: Env): [ModelChoice, ModelChoice, ModelChoice] {
  if (!real) return [MOCK_MODEL, MOCK_MODEL, MOCK_MODEL];

  const forced = (env["DEMO_PROVIDER"] ?? "").trim();
  const configured = PROVIDER_ENV.filter((p) => (env[p.keyVar] ?? "").trim() !== "");
  const chosen = forced === "" ? configured : PROVIDER_ENV.filter((p) => p.provider === forced);

  if (forced !== "" && chosen.length === 0) {
    throw new ConfigError(`DEMO_PROVIDER "${forced}" is not one of openai, anthropic, gemini, local.`);
  }
  if (forced !== "" && !configured.some((p) => p.provider === forced)) {
    throw new ConfigError(`DEMO_PROVIDER is "${forced}" but its ${chosen[0]?.keyVar ?? "key"} is not set.`);
  }
  if (chosen.length === 0) {
    throw new ConfigError(
      "--real needs at least one provider: set OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY or LOCAL_BASE_URL " +
        "(the server needs them too)."
    );
  }

  const pick = (i: number): ModelChoice => {
    const entry = chosen[i % chosen.length];
    if (entry === undefined) throw new ConfigError("no provider available");
    const override = (env[entry.modelVar] ?? "").trim();
    return { provider: entry.provider, model: override === "" ? (DEFAULT_REAL_MODELS[entry.provider] ?? "default") : override };
  };
  return [pick(0), pick(1), pick(2)];
}
