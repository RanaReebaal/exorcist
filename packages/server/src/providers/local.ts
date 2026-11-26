/**
 * Local provider: any OpenAI-compatible server at LOCAL_BASE_URL
 * (e.g. http://localhost:8080/v1). Sends `max_tokens`, which local servers
 * accept more widely than `max_completion_tokens`. LOCAL_API_KEY is optional.
 */

import { ProviderError, postJson, requireEnv } from "./http.js";
import { parseOpenAIResponse } from "./openai.js";
import type { Provider } from "./types.js";

export function localChatUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

export const localProvider: Provider = {
  id: "local",
  async chat(req) {
    const base = requireEnv("local", "LOCAL_BASE_URL");
    try {
      new URL(base);
    } catch {
      throw new ProviderError("local", "local: LOCAL_BASE_URL is not a valid URL");
    }
    const apiKey = process.env["LOCAL_API_KEY"]?.trim();
    const json = await postJson(
      "local",
      localChatUrl(base),
      apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      {
        model: req.model,
        messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
        ...(req.maxTokens !== undefined ? { max_tokens: req.maxTokens } : {}),
      }
    );
    return parseOpenAIResponse("local", json);
  },
};
