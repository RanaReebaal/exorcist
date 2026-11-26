/**
 * REST endpoints for budgets and agents.
 *
 *   PUT  /api/budgets/:scope/:id        body { limit_usd, period }
 *   GET  /api/budgets
 *   GET  /api/agents
 *   POST /api/agents/:id/banish         body (optional) { reason }
 *   POST /api/agents/:id/resurrect      body (optional) { new_limit_usd, reason }
 *
 * Errors are JSON: { "error": { "code", "message" } }.
 */

import type { Context, Hono } from "hono";
import { z } from "zod";

import type { Db } from "../ledger/db.js";
import {
  banishAgent,
  listAgents,
  listBudgets,
  resurrectAgent,
  upsertBudget,
  withSpend,
} from "./guard.js";

/** Largest accepted limit: keeps micro-dollar amounts well inside 2^53. */
const MAX_LIMIT_USD = 1_000_000_000;

const limitUsd = z.number().finite().min(0).max(MAX_LIMIT_USD);

const putBudgetParams = z.object({
  scope: z.enum(["agent", "customer"]),
  id: z.string().min(1),
});

const putBudgetBody = z.object({
  limit_usd: limitUsd,
  period: z.enum(["day", "month", "total"]),
});

const banishBody = z.object({
  reason: z.string().min(1).max(200).optional(),
});

const resurrectBody = z.object({
  new_limit_usd: limitUsd.optional(),
  reason: z.string().min(1).max(200).optional(),
});

const agentIdParam = z.string().min(1);

function errorJson(c: Context, status: 400 | 404, code: string, message: string) {
  return c.json({ error: { code, message } }, status);
}

function issuesToMessage(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
}

/** USD to integer micro-dollars. Rounds once, at the API boundary. */
function usdToMicro(usd: number): number {
  return Math.round(usd * 1_000_000);
}

type BodyResult = { ok: true; value: unknown } | { ok: false };

/** Read an optional JSON body: empty means `{}`, malformed is an error. */
async function readOptionalJson(c: Context): Promise<BodyResult> {
  const text = await c.req.text();
  if (text.trim() === "") return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

export function registerBudgetRoutes(app: Hono, db: Db): void {
  // -------------------------------------------------------------------------
  // PUT /api/budgets/:scope/:id
  // -------------------------------------------------------------------------
  app.put("/api/budgets/:scope/:id", async (c) => {
    const params = putBudgetParams.safeParse({
      scope: c.req.param("scope"),
      id: c.req.param("id"),
    });
    if (!params.success) {
      return errorJson(c, 400, "validation_error", issuesToMessage(params.error));
    }

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return errorJson(c, 400, "invalid_json", "Request body must be valid JSON.");
    }
    const body = putBudgetBody.safeParse(raw);
    if (!body.success) {
      return errorJson(c, 400, "validation_error", issuesToMessage(body.error));
    }

    const row = upsertBudget(
      db,
      params.data.scope,
      params.data.id,
      usdToMicro(body.data.limit_usd),
      body.data.period
    );
    return c.json({ budget: withSpend(db, row) });
  });

  // -------------------------------------------------------------------------
  // GET /api/budgets
  // -------------------------------------------------------------------------
  app.get("/api/budgets", (c) => c.json({ budgets: listBudgets(db) }));

  // -------------------------------------------------------------------------
  // GET /api/agents
  // -------------------------------------------------------------------------
  app.get("/api/agents", (c) => c.json({ agents: listAgents(db) }));

  // -------------------------------------------------------------------------
  // POST /api/agents/:id/banish
  // -------------------------------------------------------------------------
  app.post("/api/agents/:id/banish", async (c) => {
    const id = agentIdParam.safeParse(c.req.param("id"));
    if (!id.success) {
      return errorJson(c, 400, "validation_error", "Agent id must not be empty.");
    }
    const rawBody = await readOptionalJson(c);
    if (!rawBody.ok) {
      return errorJson(c, 400, "invalid_json", "Request body must be valid JSON.");
    }
    const body = banishBody.safeParse(rawBody.value);
    if (!body.success) {
      return errorJson(c, 400, "validation_error", issuesToMessage(body.error));
    }

    const agent = banishAgent(db, id.data, body.data.reason);
    if (agent === undefined) {
      return errorJson(c, 404, "agent_not_found", `Agent "${id.data}" has not made any calls.`);
    }
    return c.json({ agent });
  });

  // -------------------------------------------------------------------------
  // POST /api/agents/:id/resurrect
  // -------------------------------------------------------------------------
  app.post("/api/agents/:id/resurrect", async (c) => {
    const id = agentIdParam.safeParse(c.req.param("id"));
    if (!id.success) {
      return errorJson(c, 400, "validation_error", "Agent id must not be empty.");
    }
    const rawBody = await readOptionalJson(c);
    if (!rawBody.ok) {
      return errorJson(c, 400, "invalid_json", "Request body must be valid JSON.");
    }
    const body = resurrectBody.safeParse(rawBody.value);
    if (!body.success) {
      return errorJson(c, 400, "validation_error", issuesToMessage(body.error));
    }

    const agent = resurrectAgent(db, id.data, {
      newLimitMicro:
        body.data.new_limit_usd === undefined
          ? undefined
          : usdToMicro(body.data.new_limit_usd),
      reason: body.data.reason,
    });
    if (agent === undefined) {
      return errorJson(c, 404, "agent_not_found", `Agent "${id.data}" has not made any calls.`);
    }
    return c.json({ agent });
  });
}
