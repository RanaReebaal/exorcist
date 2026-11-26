/**
 * Hono application.
 *
 * Routes:
 *   POST /v1/chat   — proxy a chat request through a provider
 *   GET  /api/spend — spend summary grouped by agent or customer
 *
 * The WebSocket /ws endpoint is attached in src/index.ts (server entry-point)
 * because it requires the raw Node HTTP server for the upgrade handshake.
 * This keeps app.ts fully testable without a real server: app.request() covers
 * all HTTP routes, and ws.ts (the hub) is tested independently.
 */

import { Hono } from "hono";
import { z } from "zod";
import { randomUUID } from "node:crypto";

import type { ProviderId } from "./providers/types.js";
import { getProvider, isMockMode } from "./providers/registry.js";
import { price, lookupRate } from "./pricing/price.js";
import { insertCall, spendBy } from "./ledger/db.js";
import { hub } from "./ws.js";
import type { Db } from "./ledger/db.js";

import ratesJson from "./pricing/rates.json" with { type: "json" };

// ---------------------------------------------------------------------------
// Zod schemas
// ---------------------------------------------------------------------------

const chatBodySchema = z.object({
  provider: z.enum(["openai", "anthropic", "gemini", "local", "mock"]),
  model: z.string().min(1),
  messages: z
    .array(
      z.object({
        role: z.enum(["system", "user", "assistant"]),
        content: z.string(),
      })
    )
    .min(1),
  maxTokens: z.number().int().positive().optional(),
  agent_id: z.string().min(1).default("unknown"),
  customer_id: z.string().min(1).default("unknown"),
});

const spendQuerySchema = z.object({
  group_by: z.enum(["agent_id", "customer_id"]).default("agent_id"),
  since: z.string().datetime({ offset: true }).optional(),
});

// ---------------------------------------------------------------------------
// App factory
// ---------------------------------------------------------------------------

/**
 * Create the Hono app bound to a specific database instance.
 *
 * Accepting db as a parameter (rather than opening one here) makes it trivial
 * to pass an in-memory DB from tests.
 */
export function createApp(db: Db) {
  const app = new Hono();

  // -------------------------------------------------------------------------
  // POST /v1/chat
  // -------------------------------------------------------------------------

  app.post("/v1/chat", async (c) => {
    // Parse and validate the request body
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { error: { code: "invalid_json", message: "Request body must be valid JSON." } },
        400
      );
    }

    const parsed = chatBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: "validation_error",
            message: parsed.error.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; "),
          },
        },
        400
      );
    }

    const body = parsed.data;

    // --- BUDGET GUARD HOOK ---
    // Insert budget-guard middleware here (see budget-guard spec).
    // If the guard refuses:
    //   return c.json({ error: { code: "banished", message: "..." } }, 402);

    const provider = getProvider(body.provider as ProviderId);

    let result;
    try {
      result = await provider.chat({
        model: body.model,
        messages: body.messages,
        maxTokens: body.maxTokens,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(
        `[proxy] provider_error provider=${body.provider} model=${body.model} err=${message}`
      );
      return c.json(
        { error: { code: "provider_error", message } },
        502
      );
    }

    const { rate, priceEstimated } = lookupRate(
      body.provider,
      body.model,
      ratesJson
    );
    const costMicro = price(result.usage, rate);
    const costUsd = costMicro / 1_000_000;
    const callId = randomUUID();

    insertCall(db, {
      call_id: callId,
      agent_id: body.agent_id,
      customer_id: body.customer_id,
      provider: body.provider,
      model: body.model,
      input_tokens: result.usage.inputTokens,
      cached_input_tokens: result.usage.cachedInputTokens,
      output_tokens: result.usage.outputTokens,
      cost_micro: costMicro,
      status: "ok",
      mocked: isMockMode || body.provider === "mock",
      price_estimated: priceEstimated,
    });

    console.info(
      `[proxy] call_id=${callId} provider=${body.provider} model=${body.model}` +
        ` in=${result.usage.inputTokens} out=${result.usage.outputTokens} cost_micro=${costMicro}`
    );

    hub.broadcast("call.recorded", {
      call_id: callId,
      agent_id: body.agent_id,
      customer_id: body.customer_id,
      provider: body.provider,
      model: body.model,
      usage: result.usage,
      cost_micro: costMicro,
      cost_usd: costUsd,
    });

    return c.json({
      text: result.text,
      usage: result.usage,
      cost_usd: costUsd,
      call_id: callId,
    });
  });

  // -------------------------------------------------------------------------
  // GET /api/spend
  // -------------------------------------------------------------------------

  app.get("/api/spend", (c) => {
    const rawQuery = {
      group_by: c.req.query("group_by"),
      since: c.req.query("since"),
    };

    // Strip undefined values so zod defaults apply correctly.
    const queryInput = Object.fromEntries(
      Object.entries(rawQuery).filter(([, v]) => v !== undefined)
    );

    const parsed = spendQuerySchema.safeParse(queryInput);
    if (!parsed.success) {
      return c.json(
        {
          error: {
            code: "validation_error",
            message: parsed.error.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; "),
          },
        },
        400
      );
    }

    const { group_by, since } = parsed.data;
    const rows = spendBy(db, group_by, since);
    return c.json({ group_by, rows });
  });

  return { app };
}
