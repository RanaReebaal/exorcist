/**
 * Budget guard: migrations, transactional reserve / settle, banish and
 * resurrect, and stale-reservation cleanup.
 *
 * Every read-decide-write sequence that must be atomic runs inside a
 * `BEGIN IMMEDIATE` transaction, so two requests (or two connections to the
 * same database file) can never both claim the last of a budget.
 *
 * Amounts are integer micro-dollars. Prompt and response text never reach this
 * module.
 */

import { randomUUID } from "node:crypto";

import { insertCall } from "../ledger/db.js";
import type { Db, InsertCallParams } from "../ledger/db.js";
import { hub } from "../ws.js";
import { decide, periodStart } from "./decide.js";
import type { Budget, Period } from "./decide.js";

export type Scope = "agent" | "customer";
export type AgentState = "active" | "banished";

const EPOCH = "1970-01-01T00:00:00.000Z";

/** Reservations older than this are treated as leaked and deleted. */
export const RESERVATION_TTL_MS = 5 * 60_000;
/** How often the janitor sweeps stale reservations. */
export const CLEANUP_INTERVAL_MS = 60_000;

// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS budgets (
    scope        TEXT    NOT NULL CHECK (scope IN ('agent', 'customer')),
    id           TEXT    NOT NULL,
    limit_micro  INTEGER NOT NULL CHECK (limit_micro >= 0),
    period       TEXT    NOT NULL CHECK (period IN ('day', 'month', 'total')),
    PRIMARY KEY (scope, id)
  )`,
  `CREATE TABLE IF NOT EXISTS agents (
    agent_id     TEXT PRIMARY KEY,
    customer_id  TEXT NOT NULL,
    state        TEXT NOT NULL CHECK (state IN ('active', 'banished')),
    updated_at   TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS reservations (
    res_id        TEXT    PRIMARY KEY,
    agent_id      TEXT    NOT NULL,
    customer_id   TEXT    NOT NULL,
    amount_micro  INTEGER NOT NULL,
    created_at    TEXT    NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_agent
     ON reservations (agent_id)`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_customer
     ON reservations (customer_id)`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_created
     ON reservations (created_at)`,
  `CREATE TABLE IF NOT EXISTS events (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    ts        TEXT NOT NULL,
    agent_id  TEXT NOT NULL,
    type      TEXT NOT NULL,
    reason    TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_events_agent
     ON events (agent_id, id)`,
];

/** Create the budget-guard tables. Safe to call repeatedly. */
export function migrateBudget(db: Db): void {
  for (const sql of MIGRATIONS) {
    db.exec(sql);
  }
}

// ---------------------------------------------------------------------------
// Row types and small readers
// ---------------------------------------------------------------------------

export interface BudgetRow {
  scope: Scope;
  id: string;
  limit_micro: number;
  period: Period;
}

export interface AgentRow {
  agent_id: string;
  customer_id: string;
  state: AgentState;
  updated_at: string;
}

export function getBudget(db: Db, scope: Scope, id: string): BudgetRow | undefined {
  return db
    .prepare("SELECT scope, id, limit_micro, period FROM budgets WHERE scope = ? AND id = ?")
    .get(scope, id) as BudgetRow | undefined;
}

export function getAgent(db: Db, agentId: string): AgentRow | undefined {
  return db
    .prepare("SELECT agent_id, customer_id, state, updated_at FROM agents WHERE agent_id = ?")
    .get(agentId) as AgentRow | undefined;
}

/** The calls column behind a scope. Fixed mapping, never user input. */
function callColumn(scope: Scope): "agent_id" | "customer_id" {
  return scope === "agent" ? "agent_id" : "customer_id";
}

/** Ledger spend for one agent or customer since an ISO timestamp. */
export function spentSince(db: Db, scope: Scope, id: string, since: string): number {
  const col = callColumn(scope);
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(cost_micro), 0) AS total FROM calls WHERE ${col} = ? AND ts >= ?`
    )
    .get(id, since) as { total: number };
  return row.total;
}

/** Sum of open reservations for one agent or customer. */
export function reservedFor(db: Db, scope: Scope, id: string): number {
  const col = callColumn(scope);
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(amount_micro), 0) AS total FROM reservations WHERE ${col} = ?`
    )
    .get(id) as { total: number };
  return row.total;
}

function toBudget(row: BudgetRow | undefined): Budget {
  return row === undefined ? null : { limitMicro: row.limit_micro };
}

function budgetSummary(row: BudgetRow) {
  return {
    scope: row.scope,
    id: row.id,
    limit_micro: row.limit_micro,
    limit_usd: row.limit_micro / 1_000_000,
    period: row.period,
  };
}

// ---------------------------------------------------------------------------
// Banished payload
// ---------------------------------------------------------------------------

export interface BanishedPayload {
  agent_id: string;
  customer_id: string;
  reason: string;
  /** The budget that was hit, or null for a manual banish. */
  budget: ReturnType<typeof budgetSummary> | null;
  /** Spend counted against that budget (all-time agent spend when manual). */
  spent_micro: number;
  spent_usd: number;
  reserved_micro: number;
  estimate_micro: number;
}

function markBanished(db: Db, agentId: string, reason: string, nowIso: string): void {
  db.prepare("UPDATE agents SET state = 'banished', updated_at = ? WHERE agent_id = ?").run(
    nowIso,
    agentId
  );
  db.prepare("INSERT INTO events (ts, agent_id, type, reason) VALUES (?, ?, 'banished', ?)").run(
    nowIso,
    agentId,
    reason
  );
}

// ---------------------------------------------------------------------------
// Reserve
// ---------------------------------------------------------------------------

export interface ReserveParams {
  agentId: string;
  customerId: string;
  /** Worst-case cost of the call, integer micro-dollars. */
  estimateMicro: number;
  now?: Date;
}

export type ReserveResult =
  | { ok: true; resId: string }
  | { ok: false; kind: "already_banished"; message: string }
  | {
      ok: false;
      kind: "budget";
      reason: "agent_budget" | "customer_budget";
      message: string;
    };

interface ReserveOutcome {
  result: ReserveResult;
  banished?: BanishedPayload;
}

const UPSERT_AGENT_SQL = `
  INSERT INTO agents (agent_id, customer_id, state, updated_at)
  VALUES (?, ?, 'active', ?)
  ON CONFLICT (agent_id) DO UPDATE SET customer_id = excluded.customer_id
`;

/**
 * Atomically check the budgets and reserve the estimate.
 *
 * In one `BEGIN IMMEDIATE` transaction: upsert the agent row, refuse if it is
 * banished, read period spend and open reservations for the agent and the
 * customer, run decide(), and either insert a reservation or banish the agent.
 * The `agent.banished` event is broadcast after the transaction commits.
 */
export function reserve(db: Db, params: ReserveParams): ReserveResult {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const { agentId, customerId, estimateMicro } = params;

  const run = db.transaction((): ReserveOutcome => {
    db.prepare(UPSERT_AGENT_SQL).run(agentId, customerId, nowIso);
    const agent = getAgent(db, agentId);
    if (agent === undefined || agent.state === "banished") {
      return {
        result: {
          ok: false,
          kind: "already_banished",
          message: `Agent "${agentId}" is banished. Resurrect it to resume calls.`,
        },
      };
    }

    const agentBudgetRow = getBudget(db, "agent", agentId);
    const customerBudgetRow = getBudget(db, "customer", customerId);

    const agentSpent =
      agentBudgetRow === undefined
        ? 0
        : spentSince(db, "agent", agentId, periodStart(agentBudgetRow.period, now));
    const customerSpent =
      customerBudgetRow === undefined
        ? 0
        : spentSince(db, "customer", customerId, periodStart(customerBudgetRow.period, now));
    const agentReserved = reservedFor(db, "agent", agentId);
    const customerReserved = reservedFor(db, "customer", customerId);

    const decision = decide({
      agentBudget: toBudget(agentBudgetRow),
      customerBudget: toBudget(customerBudgetRow),
      agentSpent,
      customerSpent,
      agentReserved,
      customerReserved,
      estimate: estimateMicro,
    });

    if (decision.allow) {
      const resId = randomUUID();
      db.prepare(
        `INSERT INTO reservations (res_id, agent_id, customer_id, amount_micro, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(resId, agentId, customerId, estimateMicro, nowIso);
      return { result: { ok: true, resId } };
    }

    const hitRow = decision.reason === "agent_budget" ? agentBudgetRow : customerBudgetRow;
    const hitSpent = decision.reason === "agent_budget" ? agentSpent : customerSpent;
    const hitReserved =
      decision.reason === "agent_budget" ? agentReserved : customerReserved;
    // decide() only refuses when the budget exists.
    if (hitRow === undefined) {
      throw new Error("invariant: refused without a budget");
    }

    const reason =
      `${decision.reason}: spent ${hitSpent} + reserved ${hitReserved}` +
      ` + estimate ${estimateMicro} > limit ${hitRow.limit_micro}` +
      ` (micro-USD, ${hitRow.scope} "${hitRow.id}", period ${hitRow.period})`;
    markBanished(db, agentId, reason, nowIso);

    return {
      result: {
        ok: false,
        kind: "budget",
        reason: decision.reason,
        message:
          `Agent "${agentId}" banished: the call would exceed the ${hitRow.scope} budget` +
          ` (${hitRow.limit_micro / 1_000_000} USD per ${hitRow.period}).`,
      },
      banished: {
        agent_id: agentId,
        customer_id: customerId,
        reason,
        budget: budgetSummary(hitRow),
        spent_micro: hitSpent,
        spent_usd: hitSpent / 1_000_000,
        reserved_micro: hitReserved,
        estimate_micro: estimateMicro,
      },
    };
  });

  const outcome = run.immediate();
  if (outcome.banished !== undefined) {
    hub.broadcast("agent.banished", outcome.banished);
  }
  return outcome.result;
}

// ---------------------------------------------------------------------------
// Settle
// ---------------------------------------------------------------------------

/**
 * Replace a reservation with the ledger row for the finished call.
 *
 * Pass the actual cost on success, or cost 0 and a failure status when the
 * provider errored. The reservation delete and the ledger insert commit
 * together.
 */
export function settle(db: Db, resId: string, call: InsertCallParams): void {
  const run = db.transaction(() => {
    db.prepare("DELETE FROM reservations WHERE res_id = ?").run(resId);
    insertCall(db, call);
  });
  run.immediate();
}

// ---------------------------------------------------------------------------
// Stale reservations
// ---------------------------------------------------------------------------

/** Delete reservations older than `ttlMs`. Returns how many were removed. */
export function cleanupStaleReservations(
  db: Db,
  now: Date = new Date(),
  ttlMs: number = RESERVATION_TTL_MS
): number {
  const cutoff = new Date(now.getTime() - ttlMs).toISOString();
  return db.prepare("DELETE FROM reservations WHERE created_at < ?").run(cutoff).changes;
}

/**
 * Sweep stale reservations every minute. The timer is unref'd so it never
 * keeps the process alive. Returns a function that stops it.
 */
export function startReservationJanitor(db: Db): () => void {
  const timer = setInterval(() => {
    try {
      const removed = cleanupStaleReservations(db);
      if (removed > 0) {
        console.info(`[guard] removed ${removed} stale reservation(s)`);
      }
    } catch (err) {
      console.error(
        `[guard] reservation cleanup failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }, CLEANUP_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

// ---------------------------------------------------------------------------
// Manual banish / resurrect
// ---------------------------------------------------------------------------

/**
 * Banish an agent by hand. Returns undefined when the agent is unknown.
 * Records an `events` row and broadcasts `agent.banished`.
 */
export function banishAgent(
  db: Db,
  agentId: string,
  reason = "manual banish",
  now: Date = new Date()
): AgentRow | undefined {
  const nowIso = now.toISOString();
  const run = db.transaction((): BanishedPayload | undefined => {
    const agent = getAgent(db, agentId);
    if (agent === undefined) return undefined;
    markBanished(db, agentId, reason, nowIso);
    const spent = spentSince(db, "agent", agentId, EPOCH);
    return {
      agent_id: agentId,
      customer_id: agent.customer_id,
      reason,
      budget: null,
      spent_micro: spent,
      spent_usd: spent / 1_000_000,
      reserved_micro: reservedFor(db, "agent", agentId),
      estimate_micro: 0,
    };
  });
  const payload = run.immediate();
  if (payload === undefined) return undefined;
  hub.broadcast("agent.banished", payload);
  return getAgent(db, agentId);
}

export interface ResurrectOptions {
  /**
   * New absolute limit for the agent's own budget. An existing budget keeps
   * its period; with no budget, a `total` budget is created.
   */
  newLimitMicro?: number | undefined;
  reason?: string | undefined;
}

/**
 * Bring an agent back to `active`. Returns undefined when the agent is unknown.
 * Records an `events` row and broadcasts `agent.resurrected`.
 */
export function resurrectAgent(
  db: Db,
  agentId: string,
  opts: ResurrectOptions = {},
  now: Date = new Date()
): AgentRow | undefined {
  const nowIso = now.toISOString();
  const reason = opts.reason ?? "manual resurrect";

  const run = db.transaction((): { customerId: string } | undefined => {
    const agent = getAgent(db, agentId);
    if (agent === undefined) return undefined;
    db.prepare("UPDATE agents SET state = 'active', updated_at = ? WHERE agent_id = ?").run(
      nowIso,
      agentId
    );
    if (opts.newLimitMicro !== undefined) {
      upsertBudget(db, "agent", agentId, opts.newLimitMicro, undefined);
    }
    const eventReason =
      opts.newLimitMicro === undefined
        ? reason
        : `${reason} (new limit ${opts.newLimitMicro} micro-USD)`;
    db.prepare(
      "INSERT INTO events (ts, agent_id, type, reason) VALUES (?, ?, 'resurrected', ?)"
    ).run(nowIso, agentId, eventReason);
    return { customerId: agent.customer_id };
  });

  const done = run.immediate();
  if (done === undefined) return undefined;

  hub.broadcast("agent.resurrected", {
    agent_id: agentId,
    customer_id: done.customerId,
    reason,
    new_limit_micro: opts.newLimitMicro ?? null,
    new_limit_usd:
      opts.newLimitMicro === undefined ? null : opts.newLimitMicro / 1_000_000,
  });
  return getAgent(db, agentId);
}

// ---------------------------------------------------------------------------
// Budgets: write and list
// ---------------------------------------------------------------------------

/**
 * Create or update a budget. When `period` is undefined, an existing budget
 * keeps its period and a new one defaults to `total`.
 */
export function upsertBudget(
  db: Db,
  scope: Scope,
  id: string,
  limitMicro: number,
  period: Period | undefined
): BudgetRow {
  db.prepare(
    `INSERT INTO budgets (scope, id, limit_micro, period)
     VALUES (@scope, @id, @limit_micro, COALESCE(@period, 'total'))
     ON CONFLICT (scope, id) DO UPDATE SET
       limit_micro = excluded.limit_micro,
       period = COALESCE(@period, budgets.period)`
  ).run({ scope, id, limit_micro: limitMicro, period: period ?? null });
  const row = getBudget(db, scope, id);
  if (row === undefined) throw new Error("invariant: budget missing after upsert");
  return row;
}

/** A budget with its current period spend and open reservations. */
export function withSpend(db: Db, row: BudgetRow, now: Date = new Date()) {
  const spent = spentSince(db, row.scope, row.id, periodStart(row.period, now));
  const reserved = reservedFor(db, row.scope, row.id);
  return {
    ...budgetSummary(row),
    spent_micro: spent,
    spent_usd: spent / 1_000_000,
    reserved_micro: reserved,
    remaining_micro: Math.max(0, row.limit_micro - spent - reserved),
  };
}

export function listBudgets(db: Db, now: Date = new Date()) {
  const rows = db
    .prepare("SELECT scope, id, limit_micro, period FROM budgets ORDER BY scope, id")
    .all() as BudgetRow[];
  return rows.map((row) => withSpend(db, row, now));
}

// ---------------------------------------------------------------------------
// Agents: list
// ---------------------------------------------------------------------------

interface AgentListRow extends AgentRow {
  spent_micro: number;
  call_count: number;
  reserved_micro: number;
  /** Provider and model of the agent's most recent call; null before its first call. */
  last_provider: string | null;
  last_model: string | null;
}

export function listAgents(db: Db, now: Date = new Date()) {
  const rows = db
    .prepare(
      `SELECT
         a.agent_id, a.customer_id, a.state, a.updated_at,
         COALESCE((SELECT SUM(c.cost_micro) FROM calls c WHERE c.agent_id = a.agent_id), 0)
           AS spent_micro,
         (SELECT COUNT(*) FROM calls c WHERE c.agent_id = a.agent_id) AS call_count,
         COALESCE((SELECT SUM(r.amount_micro) FROM reservations r WHERE r.agent_id = a.agent_id), 0)
           AS reserved_micro,
         (SELECT c.provider FROM calls c WHERE c.agent_id = a.agent_id
            ORDER BY c.ts DESC, c.rowid DESC LIMIT 1) AS last_provider,
         (SELECT c.model FROM calls c WHERE c.agent_id = a.agent_id
            ORDER BY c.ts DESC, c.rowid DESC LIMIT 1) AS last_model
       FROM agents a
       ORDER BY spent_micro DESC, a.agent_id`
    )
    .all() as AgentListRow[];

  return rows.map((row) => {
    const budgetRow = getBudget(db, "agent", row.agent_id);
    return {
      agent_id: row.agent_id,
      customer_id: row.customer_id,
      state: row.state,
      updated_at: row.updated_at,
      spent_micro: row.spent_micro,
      spent_usd: row.spent_micro / 1_000_000,
      call_count: row.call_count,
      reserved_micro: row.reserved_micro,
      last_provider: row.last_provider,
      last_model: row.last_model,
      budget: budgetRow === undefined ? null : withSpend(db, budgetRow, now),
    };
  });
}
