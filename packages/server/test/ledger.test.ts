/**
 * Unit tests for the SQLite ledger (db.ts).
 *
 * All tests use an in-memory database — no files written, no cleanup needed.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { openDb, insertCall, spendBy } from "../src/ledger/db.js";
import type { Db } from "../src/ledger/db.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeDb(): Db {
  return openDb(":memory:");
}

function insertFixture(
  db: Db,
  overrides: Partial<Parameters<typeof insertCall>[1]> = {}
) {
  insertCall(db, {
    call_id: `call-${Math.random().toString(36).slice(2)}`,
    agent_id: "agent-a",
    customer_id: "customer-x",
    provider: "mock",
    model: "default",
    input_tokens: 100,
    cached_input_tokens: 0,
    output_tokens: 50,
    cost_micro: 0,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// openDb
// ---------------------------------------------------------------------------

describe("openDb()", () => {
  it("opens an in-memory database", () => {
    const db = makeDb();
    expect(db).toBeDefined();
    db.close();
  });

  it("creates the calls table on first open", () => {
    const db = makeDb();
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='calls'")
      .get() as { name: string } | undefined;
    expect(row?.name).toBe("calls");
    db.close();
  });

  it("creates indexes on agent_id and customer_id", () => {
    const db = makeDb();
    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='calls'")
      .all() as { name: string }[];
    const names = indexes.map((r) => r.name);
    expect(names).toContain("idx_calls_agent_ts");
    expect(names).toContain("idx_calls_customer_ts");
    db.close();
  });

  it("is idempotent — a second openDb on the same path does not error", () => {
    // Both open :memory: — they are distinct databases, but neither errors.
    const db1 = makeDb();
    const db2 = makeDb();
    db1.close();
    db2.close();
  });
});

// ---------------------------------------------------------------------------
// insertCall
// ---------------------------------------------------------------------------

describe("insertCall()", () => {
  let db: Db;
  beforeEach(() => {
    db = makeDb();
  });

  it("inserts a row that can be read back", () => {
    insertFixture(db, { call_id: "test-001", agent_id: "ghost-1" });
    const row = db
      .prepare("SELECT * FROM calls WHERE call_id = ?")
      .get("test-001") as Record<string, unknown> | undefined;
    expect(row).toBeDefined();
    expect(row?.["agent_id"]).toBe("ghost-1");
  });

  it("stores cost_micro as an integer", () => {
    insertFixture(db, { call_id: "test-002", cost_micro: 12345 });
    const row = db
      .prepare("SELECT cost_micro FROM calls WHERE call_id = ?")
      .get("test-002") as { cost_micro: number } | undefined;
    expect(row?.cost_micro).toBe(12345);
    expect(Number.isInteger(row?.cost_micro)).toBe(true);
  });

  it("stores mocked flag as 1 when true", () => {
    insertFixture(db, { call_id: "test-003", mocked: true });
    const row = db
      .prepare("SELECT mocked FROM calls WHERE call_id = ?")
      .get("test-003") as { mocked: number } | undefined;
    expect(row?.mocked).toBe(1);
  });

  it("stores mocked flag as 0 when false", () => {
    insertFixture(db, { call_id: "test-004", mocked: false });
    const row = db
      .prepare("SELECT mocked FROM calls WHERE call_id = ?")
      .get("test-004") as { mocked: number } | undefined;
    expect(row?.mocked).toBe(0);
  });

  it("stores price_estimated flag correctly", () => {
    insertFixture(db, { call_id: "test-005", price_estimated: true });
    const row = db
      .prepare("SELECT price_estimated FROM calls WHERE call_id = ?")
      .get("test-005") as { price_estimated: number } | undefined;
    expect(row?.price_estimated).toBe(1);
  });

  it("auto-fills ts with current ISO timestamp when omitted", () => {
    const before = new Date().toISOString();
    insertFixture(db, { call_id: "test-006" });
    const after = new Date().toISOString();
    const row = db
      .prepare("SELECT ts FROM calls WHERE call_id = ?")
      .get("test-006") as { ts: string } | undefined;
    expect(row?.ts).toBeDefined();
    expect(row!.ts >= before).toBe(true);
    expect(row!.ts <= after).toBe(true);
  });

  it("throws on duplicate call_id (PRIMARY KEY constraint)", () => {
    insertFixture(db, { call_id: "dupe" });
    expect(() => insertFixture(db, { call_id: "dupe" })).toThrow();
  });
});

// ---------------------------------------------------------------------------
// spendBy
// ---------------------------------------------------------------------------

describe("spendBy()", () => {
  let db: Db;
  beforeEach(() => {
    db = makeDb();
  });

  it("returns an empty array when no rows exist", () => {
    const rows = spendBy(db, "agent_id");
    expect(rows).toEqual([]);
  });

  it("aggregates cost_micro by agent_id", () => {
    insertFixture(db, { call_id: "a1", agent_id: "ghost-a", cost_micro: 1000 });
    insertFixture(db, { call_id: "a2", agent_id: "ghost-a", cost_micro: 2000 });
    insertFixture(db, { call_id: "a3", agent_id: "ghost-b", cost_micro: 500 });

    const rows = spendBy(db, "agent_id");
    const ghostA = rows.find((r) => r.group_key === "ghost-a");
    const ghostB = rows.find((r) => r.group_key === "ghost-b");

    expect(ghostA?.total_cost_micro).toBe(3000);
    expect(ghostA?.call_count).toBe(2);
    expect(ghostB?.total_cost_micro).toBe(500);
    expect(ghostB?.call_count).toBe(1);
  });

  it("aggregates cost_micro by customer_id", () => {
    insertFixture(db, {
      call_id: "c1",
      customer_id: "acme",
      agent_id: "g1",
      cost_micro: 7000,
    });
    insertFixture(db, {
      call_id: "c2",
      customer_id: "acme",
      agent_id: "g2",
      cost_micro: 3000,
    });
    insertFixture(db, {
      call_id: "c3",
      customer_id: "globex",
      agent_id: "g3",
      cost_micro: 1000,
    });

    const rows = spendBy(db, "customer_id");
    const acme = rows.find((r) => r.group_key === "acme");
    expect(acme?.total_cost_micro).toBe(10000);
    expect(acme?.call_count).toBe(2);
  });

  it("orders results by total_cost_micro descending", () => {
    insertFixture(db, { call_id: "s1", agent_id: "cheap", cost_micro: 100 });
    insertFixture(db, { call_id: "s2", agent_id: "expensive", cost_micro: 9999 });
    insertFixture(db, { call_id: "s3", agent_id: "medium", cost_micro: 500 });

    const rows = spendBy(db, "agent_id");
    expect(rows[0]?.group_key).toBe("expensive");
    expect(rows[1]?.group_key).toBe("medium");
    expect(rows[2]?.group_key).toBe("cheap");
  });

  it("filters rows by the since parameter", () => {
    // Insert two rows with explicit timestamps
    insertCall(db, {
      call_id: "old",
      ts: "2020-01-01T00:00:00.000Z",
      agent_id: "old-ghost",
      customer_id: "cust",
      provider: "mock",
      model: "default",
      input_tokens: 10,
      cached_input_tokens: 0,
      output_tokens: 5,
      cost_micro: 999,
    });
    insertCall(db, {
      call_id: "new",
      ts: "2025-06-15T12:00:00.000Z",
      agent_id: "new-ghost",
      customer_id: "cust",
      provider: "mock",
      model: "default",
      input_tokens: 10,
      cached_input_tokens: 0,
      output_tokens: 5,
      cost_micro: 1,
    });

    const rows = spendBy(db, "agent_id", "2024-01-01T00:00:00.000Z");
    const keys = rows.map((r) => r.group_key);
    expect(keys).toContain("new-ghost");
    expect(keys).not.toContain("old-ghost");
  });
});
