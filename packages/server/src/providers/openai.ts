/**
 * OpenAI-compatible Chat Completions adapter. Also used by the local provider.
 *
 * Usage mapping: `prompt_tokens` includes cached tokens, and the pricing model
 * bills `inputTokens` and `cachedInputTokens` separately, so
 * inputTokens = prompt_tokens - prompt_tokens_details.cached_tokens.
 */

import { ProviderError, asObject, count, postJson, requireEnv } from "./http.js";
import type { ChatRequest, ChatResult, Provider, ProviderId, Usage } from "./types.js";

export function parseOpenAIResponse(provider: ProviderId, json: unknown): ChatResult {
  const root = asObject(json);
  const choices = root?.["choices"];
  const first = Array.isArray(choices) ? asObject(choices[0]) : undefined;
  const message = asObject(first?.["message"]);
  const content = message?.["content"];
  const usageObj = asObject(root?.["usage"]);
  if (typeof content !== "string" || usageObj === undefined) {
    throw new ProviderError(provider, `${provider}: unexpected response shape`);
  }
  const promptTokens = count(usageObj["prompt_tokens"]);
  const cached = Math.min(count(asObject(usageObj["prompt_tokens_details"])?.["cached_tokens"]), promptTokens);
  const usage: Usage = {
    inputTokens: promptTokens - cached,
    cachedInputTokens: cached,
    outputTokens: count(usageObj["completion_tokens"]),
  };
  return { text: content, usage };
}

export function buildOpenAIBody(req: ChatRequest): Record<string, unknown> {
  return {
    model: req.model,
    messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
    ...(req.maxTokens !== undefined ? { max_completion_tokens: req.maxTokens } : {}),
  };
}

export const openaiProvider: Provider = {
  id: "openai",
  async chat(req) {
    const key = requireEnv("openai", "OPENAI_API_KEY");
    const json = await postJson(
      "openai",
      "https://api.openai.com/v1/chat/completions",
      { authorization: `Bearer ${key}` },
      buildOpenAIBody(req)
    );
    return parseOpenAIResponse("openai", json);
  },
};
