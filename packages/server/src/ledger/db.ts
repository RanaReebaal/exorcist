/**
 * SQLite ledger — opens data/exorcist.db and runs migrations.
 *
 * Pass ":memory:" (or any temp path) to openDb() to get an isolated
 * in-memory database suitable for tests.
 */

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Db = Database.Database;

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS calls (
    call_id               TEXT    PRIMARY KEY,
    ts                    TEXT    NOT NULL,
    agent_id              TEXT    NOT NULL,
    customer_id           TEXT    NOT NULL,
    provider              TEXT    NOT NULL,
    model                 TEXT    NOT NULL,
    input_tokens          INTEGER NOT NULL,
    cached_input_tokens   INTEGER NOT NULL,
    output_tokens         INTEGER NOT NULL,
    cost_micro            INTEGER NOT NULL,
    status                TEXT    NOT NULL,
    mocked                INTEGER NOT NULL,
    price_estimated       INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_calls_agent_ts
     ON calls (agent_id, ts)`,
  `CREATE INDEX IF NOT EXISTS idx_calls_customer_ts
     ON calls (customer_id, ts)`,
];

function migrate(db: Db): void {
  db.pragma("journal_mode = WAL");
  for (const sql of MIGRATIONS) {
    db.exec(sql);
  }
}

// ---------------------------------------------------------------------------
// Open
// ---------------------------------------------------------------------------

/**
 * Open (or create) a SQLite database and run migrations.
 *
 * @param path  File path, or ":memory:" for a transient in-memory DB.
 *              Defaults to "data/exorcist.db".
 */
export function openDb(path = "data/exorcist.db"): Db {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  migrate(db);
  return db;
}

// ---------------------------------------------------------------------------
// Row type
// ---------------------------------------------------------------------------

export interface CallRow {
  call_id: string;
  ts: string;
  agent_id: string;
  customer_id: string;
  provider: string;
  model: string;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  cost_micro: number;
  status: string;
  mocked: 0 | 1;
  price_estimated: 0 | 1;
}

// ---------------------------------------------------------------------------
// insertCall
// ---------------------------------------------------------------------------

export interface InsertCallParams {
  call_id: string;
  ts?: string;
  agent_id: string;
  customer_id: string;
  provider: string;
  model: string;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  cost_micro: number;
  status?: string;
  mocked?: boolean;
  price_estimated?: boolean;
}

const INSERT_SQL = `
  INSERT INTO calls (
    call_id, ts, agent_id, customer_id, provider, model,
    input_tokens, cached_input_tokens, output_tokens,
    cost_micro, status, mocked, price_estimated
  ) VALUES (
    @call_id, @ts, @agent_id, @customer_id, @provider, @model,
    @input_tokens, @cached_input_tokens, @output_tokens,
    @cost_micro, @status, @mocked, @price_estimated
  )
`;

export function insertCall(db: Db, params: InsertCallParams): void {
  const stmt = db.prepare(INSERT_SQL);
  stmt.run({
    call_id: params.call_id,
    ts: params.ts ?? new Date().toISOString(),
    agent_id: params.agent_id,
    customer_id: params.customer_id,
    provider: params.provider,
    model: params.model,
    input_tokens: params.input_tokens,
    cached_input_tokens: params.cached_input_tokens,
    output_tokens: params.output_tokens,
    cost_micro: params.cost_micro,
    status: params.status ?? "ok",
    mocked: params.mocked ? 1 : 0,
    price_estimated: params.price_estimated ? 1 : 0,
  });
}

// ---------------------------------------------------------------------------
// spendBy
// ---------------------------------------------------------------------------

export type SpendGroup = "agent_id" | "customer_id";

export interface SpendRow {
  group_key: string;
  total_cost_micro: number;
  call_count: number;
}

/**
 * Aggregate total spend grouped by agent or customer.
 *
 * @param db        Open database.
 * @param groupBy   Column to group by: "agent_id" or "customer_id".
 * @param since     ISO timestamp (inclusive lower bound). Defaults to epoch.
 */
export function spendBy(
  db: Db,
  groupBy: SpendGroup,
  since = "1970-01-01T00:00:00.000Z"
): SpendRow[] {
  // groupBy is an enum — safe to interpolate (not user input at the SQL boundary)
  const sql = `
    SELECT
      ${groupBy}        AS group_key,
      SUM(cost_micro)   AS total_cost_micro,
      COUNT(*)          AS call_count
    FROM calls
    WHERE ts >= @since
    GROUP BY ${groupBy}
    ORDER BY total_cost_micro DESC
  `;
  return db.prepare(sql).all({ since }) as SpendRow[];
}
