/**
 * Mock provider — deterministic, no network calls.
 *
 * Usage:
 *   inputTokens  = ceil(total prompt chars / 4)
 *   outputTokens = 50 (fixed)
 *   cachedInputTokens = 0
 *
 * Text is a rotating set of short spooky lines so demos look lively.
 */

import type { ChatRequest, ChatResult, Provider } from "./types.js";

const SPOOKY_LINES = [
  "👻 The spirits whisper… but your budget holds.",
  "🕯️ A chill runs through the ledger. All costs accounted for.",
  "🕸️ The ghost observes. No token goes unpriced.",
  "🦇 Darkness descends. The séance has recorded your call.",
  "⚰️ Another soul processed. The ledger never sleeps.",
  "🎃 Trick or treat — here is your deterministic response.",
  "🌙 The banished shall not pass. Your budget is safe tonight.",
  "🕰️ Time ticks for every token. This one cost nothing.",
];

let callCount = 0;

export const mockProvider: Provider = {
  id: "mock",

  async chat(req: ChatRequest): Promise<ChatResult> {
    // Count total prompt characters across all messages
    const totalChars = req.messages.reduce(
      (sum, msg) => sum + msg.content.length,
      0
    );

    const inputTokens = Math.ceil(totalChars / 4);
    const outputTokens = 50;
    const cachedInputTokens = 0;

    // Rotate through spooky lines deterministically
    const text = SPOOKY_LINES[callCount % SPOOKY_LINES.length] ?? SPOOKY_LINES[0]!;
    callCount += 1;

    return {
      text,
      usage: { inputTokens, cachedInputTokens, outputTokens },
    };
  },
};
