/**
 * Integration tests for POST /v1/chat (and related routes).
 *
 * These run with EXORCIST_MODE=mock (set per-test via environment stub) so
 * no network calls are made.  Each test gets its own in-memory database via
 * createApp() so tests are fully isolated.
 *
 * We use app.request() (Hono's built-in test helper) so no real HTTP server
 * is started.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { openDb } from "../src/ledger/db.js";
import { createApp } from "../src/app.js";
import type { Db } from "../src/ledger/db.js";

// ---------------------------------------------------------------------------
// Mock-mode setup
//
// The registry reads process.env.EXORCIST_MODE at module load time (isMockMode
// is a const). To keep tests simple we force the mock provider directly by
// setting the env before the registry module is first imported. Because vitest
// isolates modules per test file this is safe.
// ---------------------------------------------------------------------------

// Force mock mode for all tests in this file.
vi.stubEnv("EXORCIST_MODE", "mock");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeDb(): Db {
  return openDb(":memory:");
}

function makeApp(db: Db) {
  return createApp(db).app;
}

const VALID_BODY = {
  provider: "mock",
  model: "default",
  messages: [{ role: "user", content: "Hello ghost!" }],
  agent_id: "test-agent",
  customer_id: "test-customer",
};

// ---------------------------------------------------------------------------
// Happy-path
// ---------------------------------------------------------------------------

describe("POST /v1/chat — happy path", () => {
  let db: Db;
  beforeEach(() => {
    db = makeDb();
  });
  afterEach(() => {
    db.close();
  });

  it("returns 200 with the expected shape", async () => {
    const app = makeApp(db);
    const res = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(VALID_BODY),
    });

    expect(res.status).toBe(200);

    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toHaveProperty("text");
    expect(json).toHaveProperty("usage");
    expect(json).toHaveProperty("cost_usd");
    expect(json).toHaveProperty("call_id");
  });

  it("cost_usd is a non-negative number", async () => {
    const app = makeApp(db);
    const res = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(VALID_BODY),
    });
    const json = (await res.json()) as { cost_usd: unknown };
    expect(typeof json.cost_usd).toBe("number");
    expect(json.cost_usd as number).toBeGreaterThanOrEqual(0);
  });

  it("call_id is a UUID string", async () => {
    const app = makeApp(db);
    const res = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(VALID_BODY),
    });
    const json = (await res.json()) as { call_id: unknown };
    expect(typeof json.call_id).toBe("string");
    expect((json.call_id as string)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
  });

  it("usage has inputTokens, cachedInputTokens, outputTokens as integers", async () => {
    const app = makeApp(db);
    const res = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(VALID_BODY),
    });
    const json = (await res.json()) as {
      usage: { inputTokens: number; cachedInputTokens: number; outputTokens: number };
    };
    expect(Number.isInteger(json.usage.inputTokens)).toBe(true);
    expect(Number.isInteger(json.usage.cachedInputTokens)).toBe(true);
    expect(Number.isInteger(json.usage.outputTokens)).toBe(true);
  });

  it("writes a row to the ledger", async () => {
    const app = makeApp(db);
    const res = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(VALID_BODY),
    });
    const json = (await res.json()) as { call_id: string };

    const row = db
      .prepare("SELECT * FROM calls WHERE call_id = ?")
      .get(json.call_id) as Record<string, unknown> | undefined;
    expect(row).toBeDefined();
    expect(row?.["agent_id"]).toBe("test-agent");
    expect(row?.["customer_id"]).toBe("test-customer");
    expect(row?.["provider"]).toBe("mock");
  });

  it("ledger row has non-negative cost_micro", async () => {
    const app = makeApp(db);
    const res = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(VALID_BODY),
    });
    const json = (await res.json()) as { call_id: string };

    const row = db
      .prepare("SELECT cost_micro FROM calls WHERE call_id = ?")
      .get(json.call_id) as { cost_micro: number } | undefined;
    expect(row?.cost_micro).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(row?.cost_micro)).toBe(true);
  });

  it("defaulting: omitted agent_id becomes 'unknown'", async () => {
    const app = makeApp(db);
    const body = {
      provider: "mock",
      model: "default",
      messages: [{ role: "user", content: "hi" }],
    };
    const res = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { call_id: string };
    const row = db
      .prepare("SELECT agent_id FROM calls WHERE call_id = ?")
      .get(json.call_id) as { agent_id: string } | undefined;
    expect(row?.agent_id).toBe("unknown");
  });
});

// ---------------------------------------------------------------------------
// 400 — validation errors
// ---------------------------------------------------------------------------

describe("POST /v1/chat — 400 validation errors", () => {
  let db: Db;
  beforeEach(() => { db = makeDb(); });
  afterEach(() => { db.close(); });

  it("returns 400 for an empty messages array", async () => {
    const app = makeApp(db);
    const res = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...VALID_BODY, messages: [] }),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("validation_error");
  });

  it("returns 400 for an unknown provider", async () => {
    const app = makeApp(db);
    const res = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...VALID_BODY, provider: "skynet" }),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("validation_error");
  });

  it("returns 400 for missing model field", async () => {
    const app = makeApp(db);
    const { model: _model, ...bodyWithoutModel } = VALID_BODY;
    const res = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bodyWithoutModel),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid JSON body", async () => {
    const app = makeApp(db);
    const res = await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not json at all",
    });
    expect(res.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// GET /api/spend
// ---------------------------------------------------------------------------

describe("GET /api/spend", () => {
  let db: Db;
  beforeEach(() => { db = makeDb(); });
  afterEach(() => { db.close(); });

  it("returns group_by and rows fields", async () => {
    const app = makeApp(db);
    const res = await app.request("/api/spend");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { group_by: string; rows: unknown[] };
    expect(json.group_by).toBe("agent");
    expect(Array.isArray(json.rows)).toBe(true);
  });

  it("reflects spend after a successful /v1/chat call", async () => {
    const app = makeApp(db);

    await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...VALID_BODY,
        agent_id: "spend-test-agent",
      }),
    });

    const res = await app.request("/api/spend?group_by=agent");
    const json = (await res.json()) as {
      rows: { group_key: string; call_count: number }[];
    };
    const row = json.rows.find((r) => r.group_key === "spend-test-agent");
    expect(row).toBeDefined();
    expect(row?.call_count).toBe(1);
  });

  it("supports group_by=customer", async () => {
    const app = makeApp(db);

    await app.request("/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...VALID_BODY, customer_id: "acme-corp" }),
    });

    const res = await app.request("/api/spend?group_by=customer");
    const json = (await res.json()) as {
      group_by: string;
      rows: { group_key: string }[];
    };
    expect(json.group_by).toBe("customer");
    expect(json.rows.some((r) => r.group_key === "acme-corp")).toBe(true);
  });

  it("rejects the old column-name values agent_id and customer_id", async () => {
    const app = makeApp(db);
    expect((await app.request("/api/spend?group_by=agent_id")).status).toBe(400);
    expect((await app.request("/api/spend?group_by=customer_id")).status).toBe(400);
  });

  it("returns 400 for invalid group_by value", async () => {
    const app = makeApp(db);
    const res = await app.request("/api/spend?group_by=banana");
    expect(res.status).toBe(400);
  });
});
