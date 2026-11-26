/**
 * Gemini generateContent adapter.
 *
 * Usage mapping: `promptTokenCount` includes cached content, so
 * inputTokens = promptTokenCount - cachedContentTokenCount.
 * outputTokens = candidatesTokenCount + thoughtsTokenCount (thinking tokens
 * are billed as output).
 */

import { ProviderError, asObject, count, postJson, requireEnv } from "./http.js";
import type { ChatRequest, ChatResult, Provider } from "./types.js";

export function buildGeminiBody(req: ChatRequest): Record<string, unknown> {
  const system = req.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const contents = req.messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  return {
    contents,
    ...(system !== "" ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    ...(req.maxTokens !== undefined ? { generationConfig: { maxOutputTokens: req.maxTokens } } : {}),
  };
}

export function parseGeminiResponse(json: unknown): ChatResult {
  const root = asObject(json);
  const meta = asObject(root?.["usageMetadata"]);
  const candidates = root?.["candidates"];
  if (meta === undefined) {
    throw new ProviderError("gemini", "gemini: unexpected response shape");
  }
  const first = Array.isArray(candidates) ? asObject(candidates[0]) : undefined;
  const parts = asObject(first?.["content"])?.["parts"];
  const text = Array.isArray(parts)
    ? parts
        .map((p) => asObject(p))
        .filter((p) => typeof p?.["text"] === "string" && p["thought"] !== true)
        .map((p) => p?.["text"] as string)
        .join("")
    : "";
  const prompt = count(meta["promptTokenCount"]);
  const cached = Math.min(count(meta["cachedContentTokenCount"]), prompt);
  return {
    text,
    usage: {
      inputTokens: prompt - cached,
      cachedInputTokens: cached,
      outputTokens: count(meta["candidatesTokenCount"]) + count(meta["thoughtsTokenCount"]),
    },
  };
}

export const geminiProvider: Provider = {
  id: "gemini",
  async chat(req) {
    const key = requireEnv("gemini", "GEMINI_API_KEY");
    // Key goes in a header, not the URL, so it cannot leak through logged URLs.
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(req.model)}:generateContent`;
    const json = await postJson("gemini", url, { "x-goog-api-key": key }, buildGeminiBody(req));
    return parseGeminiResponse(json);
  },
};
