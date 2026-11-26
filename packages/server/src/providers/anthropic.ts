/**
 * Anthropic Messages API adapter.
 *
 * Usage mapping: `input_tokens` already excludes cache reads, so
 * inputTokens = input_tokens, cachedInputTokens = cache_read_input_tokens,
 * outputTokens = output_tokens. Cache-creation tokens are not counted
 * separately (no prompt caching is requested by this adapter).
 */

import { ProviderError, asObject, count, postJson, requireEnv } from "./http.js";
import type { ChatRequest, ChatResult, Provider } from "./types.js";

const DEFAULT_MAX_TOKENS = 1024;

export function buildAnthropicBody(req: ChatRequest): Record<string, unknown> {
  const system = req.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const messages = req.messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role, content: m.content }));
  return {
    model: req.model,
    max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
    messages,
    ...(system !== "" ? { system } : {}),
  };
}

export function parseAnthropicResponse(json: unknown): ChatResult {
  const root = asObject(json);
  const blocks = root?.["content"];
  const usageObj = asObject(root?.["usage"]);
  if (!Array.isArray(blocks) || usageObj === undefined) {
    throw new ProviderError("anthropic", "anthropic: unexpected response shape");
  }
  const text = blocks
    .map((b) => asObject(b))
    .filter((b) => b?.["type"] === "text" && typeof b["text"] === "string")
    .map((b) => b?.["text"] as string)
    .join("");
  return {
    text,
    usage: {
      inputTokens: count(usageObj["input_tokens"]),
      cachedInputTokens: count(usageObj["cache_read_input_tokens"]),
      outputTokens: count(usageObj["output_tokens"]),
    },
  };
}

export const anthropicProvider: Provider = {
  id: "anthropic",
  async chat(req) {
    const key = requireEnv("anthropic", "ANTHROPIC_API_KEY");
    const json = await postJson(
      "anthropic",
      "https://api.anthropic.com/v1/messages",
      { "x-api-key": key, "anthropic-version": "2023-06-01" },
      buildAnthropicBody(req)
    );
    return parseAnthropicResponse(json);
  },
};
