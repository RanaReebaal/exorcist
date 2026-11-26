/**
 * Fixture-based tests of each provider's usage mapping, plus request-building
 * checks and a check that adapters never leak keys or prompts in errors.
 * Fixtures are shaped like real API responses (trimmed).
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { parseOpenAIResponse, buildOpenAIBody, openaiProvider } from "../src/providers/openai.js";
import { parseAnthropicResponse, buildAnthropicBody } from "../src/providers/anthropic.js";
import { parseGeminiResponse, buildGeminiBody } from "../src/providers/gemini.js";
import { localChatUrl, localProvider } from "../src/providers/local.js";
import { ProviderError } from "../src/providers/http.js";

const openaiFixture = {
  id: "chatcmpl-abc123",
  object: "chat.completion",
  model: "gpt-4o-mini-2024-07-18",
  choices: [{ index: 0, message: { role: "assistant", content: "Hello there." }, finish_reason: "stop" }],
  usage: {
    prompt_tokens: 2006,
    completion_tokens: 12,
    total_tokens: 2018,
    prompt_tokens_details: { cached_tokens: 1920, audio_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 0 },
  },
};

const anthropicFixture = {
  id: "msg_01XFDUDYJgAACzvnptvVoYEL",
  type: "message",
  role: "assistant",
  model: "claude-3-5-haiku-20241022",
  content: [
    { type: "text", text: "Hello " },
    { type: "text", text: "there." },
  ],
  stop_reason: "end_turn",
  usage: {
    input_tokens: 86,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 1920,
    output_tokens: 12,
  },
};

const geminiFixture = {
  candidates: [
    {
      content: { role: "model", parts: [{ text: "Hello there." }] },
      finishReason: "STOP",
      index: 0,
    },
  ],
  usageMetadata: {
    promptTokenCount: 2006,
    cachedContentTokenCount: 1920,
    candidatesTokenCount: 12,
    thoughtsTokenCount: 40,
    totalTokenCount: 2058,
  },
  modelVersion: "gemini-2.5-flash",
};

describe("openai usage mapping", () => {
  it("splits cached tokens out of prompt_tokens", () => {
    const r = parseOpenAIResponse("openai", openaiFixture);
    expect(r.text).toBe("Hello there.");
    expect(r.usage).toEqual({ inputTokens: 86, cachedInputTokens: 1920, outputTokens: 12 });
  });

  it("treats missing prompt_tokens_details as no cache", () => {
    const r = parseOpenAIResponse("openai", {
      ...openaiFixture,
      usage: { prompt_tokens: 10, completion_tokens: 3 },
    });
    expect(r.usage).toEqual({ inputTokens: 10, cachedInputTokens: 0, outputTokens: 3 });
  });

  it("rejects a response without usage", () => {
    expect(() => parseOpenAIResponse("openai", { choices: openaiFixture.choices })).toThrow(ProviderError);
  });

  it("builds the request body", () => {
    expect(
      buildOpenAIBody({ model: "gpt-4o-mini", messages: [{ role: "user", content: "hi" }], maxTokens: 50 })
    ).toEqual({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
      max_completion_tokens: 50,
    });
  });
});

describe("local (OpenAI-compatible) usage mapping", () => {
  it("parses a llama.cpp style response without cache details", () => {
    const r = parseOpenAIResponse("local", {
      choices: [{ message: { role: "assistant", content: "ok" } }],
      usage: { prompt_tokens: 25, completion_tokens: 7, total_tokens: 32 },
    });
    expect(r.usage).toEqual({ inputTokens: 25, cachedInputTokens: 0, outputTokens: 7 });
  });

  it("joins the base URL without doubling slashes", () => {
    expect(localChatUrl("http://localhost:8080/v1/")).toBe("http://localhost:8080/v1/chat/completions");
    expect(localChatUrl("http://localhost:8080/v1")).toBe("http://localhost:8080/v1/chat/completions");
  });
});

describe("anthropic usage mapping", () => {
  it("uses input_tokens, cache_read_input_tokens and output_tokens as is", () => {
    const r = parseAnthropicResponse(anthropicFixture);
    expect(r.text).toBe("Hello there.");
    expect(r.usage).toEqual({ inputTokens: 86, cachedInputTokens: 1920, outputTokens: 12 });
  });

  it("defaults cache reads to 0 when the field is absent", () => {
    const r = parseAnthropicResponse({
      ...anthropicFixture,
      usage: { input_tokens: 5, output_tokens: 2 },
    });
    expect(r.usage).toEqual({ inputTokens: 5, cachedInputTokens: 0, outputTokens: 2 });
  });

  it("moves system messages to the top-level system field and sets max_tokens", () => {
    const body = buildAnthropicBody({
      model: "claude-3-5-haiku-latest",
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: "hi" },
      ],
    });
    expect(body["system"]).toBe("be brief");
    expect(body["messages"]).toEqual([{ role: "user", content: "hi" }]);
    expect(typeof body["max_tokens"]).toBe("number");
  });
});

describe("gemini usage mapping", () => {
  it("subtracts cached from prompt and adds thoughts to output", () => {
    const r = parseGeminiResponse(geminiFixture);
    expect(r.text).toBe("Hello there.");
    expect(r.usage).toEqual({ inputTokens: 86, cachedInputTokens: 1920, outputTokens: 52 });
  });

  it("handles a response with no cached or thinking tokens", () => {
    const r = parseGeminiResponse({
      candidates: geminiFixture.candidates,
      usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4, totalTokenCount: 13 },
    });
    expect(r.usage).toEqual({ inputTokens: 9, cachedInputTokens: 0, outputTokens: 4 });
  });

  it("ignores thought parts in the returned text", () => {
    const r = parseGeminiResponse({
      candidates: [{ content: { parts: [{ text: "secret thinking", thought: true }, { text: "answer" }] } }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
    });
    expect(r.text).toBe("answer");
  });

  it("maps roles and system instruction", () => {
    const body = buildGeminiBody({
      model: "gemini-2.5-flash",
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
      ],
      maxTokens: 20,
    });
    expect(body["contents"]).toEqual([
      { role: "user", parts: [{ text: "hi" }] },
      { role: "model", parts: [{ text: "hello" }] },
    ]);
    expect(body["systemInstruction"]).toEqual({ parts: [{ text: "be brief" }] });
    expect(body["generationConfig"]).toEqual({ maxOutputTokens: 20 });
  });
});

describe("adapter errors", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
  });

  it("fails clearly when the key is missing", async () => {
    delete process.env["OPENAI_API_KEY"];
    await expect(openaiProvider.chat({ model: "m", messages: [{ role: "user", content: "x" }] })).rejects.toThrow(
      /OPENAI_API_KEY is not set/
    );
  });

  it("does not put the prompt or key in an HTTP error message", async () => {
    process.env["OPENAI_API_KEY"] = "sk-test-SECRET";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { message: "echo: my private prompt" } }), { status: 429 }))
    );
    const err = await openaiProvider
      .chat({ model: "m", messages: [{ role: "user", content: "my private prompt" }] })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    const e = err as ProviderError;
    expect(e.providerStatus).toBe(429);
    expect(e.message).toBe("openai: HTTP 429");
    expect(e.message).not.toContain("SECRET");
    expect(e.message).not.toContain("private");
  });

  it("local requires LOCAL_BASE_URL", async () => {
    delete process.env["LOCAL_BASE_URL"];
    await expect(localProvider.chat({ model: "m", messages: [{ role: "user", content: "x" }] })).rejects.toThrow(
      /LOCAL_BASE_URL is not set/
    );
  });
});
