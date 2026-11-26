/**
 * MCP tool definitions. Each tool validates its input with zod, calls the
 * Exorcist REST API through an `ExorcistClient`, and returns a plain-language
 * summary followed by a JSON block. Failures become MCP error results (never
 * thrown), with a message that says what to do.
 */

import { z } from "zod";

import { ExorcistClient, ExorcistError } from "./client.js";
import { describeSince, formatUsd, percentOf } from "./format.js";

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
  // The SDK's CallToolResult allows extra keys, so its type has a string index signature.
  [key: string]: unknown;
}

function ok(summary: string, data: unknown): ToolResult {
  return {
    content: [{ type: "text", text: `${summary}\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\`` }],
  };
}

function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

const MAX_LIMIT_USD = 1_000_000_000;

const idField = (what: string) => z.string().min(1).max(200).describe(what);
const sinceField = z
  .string()
  .datetime({ offset: true })
  .describe("Only count calls at or after this ISO 8601 time, e.g. 2026-11-26T00:00:00Z. Default: all time.")
  .optional();
const limitField = z.number().finite().min(0).max(MAX_LIMIT_USD);
const periodField = z.enum(["day", "month", "total"]);

const whoShape = {
  customer_id: idField("Only agents of this customer, e.g. ACME.").optional(),
  since: sinceField,
};
const spendShape = {
  group_by: z.enum(["agent", "customer"]).describe("Group the totals by agent or by customer."),
  since: sinceField,
};
const banishShape = {
  agent_id: idField("The agent to banish, e.g. loopy-agent."),
  reason: z.string().min(1).max(200).describe("Why it is being banished (shown in the dashboard).").optional(),
};
const resurrectShape = {
  agent_id: idField("The agent to bring back, e.g. loopy-agent."),
  new_limit_usd: limitField
    .describe("New limit in USD for this agent's own budget. Keeps its period; creates a total budget if none exists.")
    .optional(),
};
const budgetShape = {
  scope: z.enum(["agent", "customer"]).describe("Whether the budget applies to one agent or to one customer."),
  id: idField("The agent id or customer id."),
  limit_usd: limitField.describe("Budget limit in USD."),
  period: periodField.describe("Budget period: day, month or total."),
};

// ---------------------------------------------------------------------------
// Response schemas (only the fields the tools read)
// ---------------------------------------------------------------------------

const agentSchema = z.object({
  agent_id: z.string(),
  customer_id: z.string(),
  state: z.enum(["active", "banished"]),
  spent_micro: z.number(),
  call_count: z.number(),
  last_provider: z.string().nullable().optional(),
  last_model: z.string().nullable().optional(),
  budget: z
    .object({
      limit_micro: z.number(),
      period: periodField,
      spent_micro: z.number(),
    })
    .nullable(),
});
const agentsResponse = z.object({ agents: z.array(agentSchema) });

const spendResponse = z.object({
  group_by: z.enum(["agent", "customer"]),
  rows: z.array(
    z.object({
      group_key: z.string(),
      total_cost_micro: z.number(),
      call_count: z.number(),
    })
  ),
});

const agentStatusResponse = z.object({
  agent: z.object({
    agent_id: z.string(),
    customer_id: z.string(),
    state: z.enum(["active", "banished"]),
  }),
});

const budgetResponse = z.object({
  budget: z.object({
    scope: z.enum(["agent", "customer"]),
    id: z.string(),
    limit_micro: z.number(),
    period: periodField,
    spent_micro: z.number(),
    remaining_micro: z.number(),
  }),
});

/** Parse a server reply, failing with a clear message when its shape is unexpected. */
function readReply<T>(schema: z.ZodType<T>, json: unknown, what: string): T {
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new ExorcistError(
      `The server's ${what} reply had an unexpected shape (${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}). The MCP server and Exorcist server may be different versions.`
    );
  }
  return parsed.data;
}

function periodText(period: "day" | "month" | "total"): string {
  return period === "total" ? "in total" : `per ${period}`;
}

function query(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, value);
  }
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

function agentPath(agentId: string, action: "banish" | "resurrect"): string {
  return `/api/agents/${encodeURIComponent(agentId)}/${action}`;
}

// ---------------------------------------------------------------------------
// Tool handlers
// ---------------------------------------------------------------------------

type Input<S extends z.ZodRawShape> = z.infer<z.ZodObject<S>>;

export async function whoIsHaunting(input: Input<typeof whoShape>, client: ExorcistClient): Promise<ToolResult> {
  const [agentsJson, spendJson] = await Promise.all([
    client.request("GET", "/api/agents"),
    client.request("GET", `/api/spend${query({ group_by: "agent", since: input.since })}`),
  ]);
  const { agents } = readReply(agentsResponse, agentsJson, "agents");
  const { rows } = readReply(spendResponse, spendJson, "spend");

  const windowSpend = new Map(rows.map((r) => [r.group_key, r]));
  const ranked = agents
    .filter((a) => input.customer_id === undefined || a.customer_id === input.customer_id)
    .map((a) => ({
      agent: a,
      spentMicro: windowSpend.get(a.agent_id)?.total_cost_micro ?? 0,
      calls: windowSpend.get(a.agent_id)?.call_count ?? 0,
    }))
    .sort((x, y) => y.spentMicro - x.spentMicro || x.agent.agent_id.localeCompare(y.agent.agent_id));

  const scope = input.customer_id === undefined ? "all customers" : input.customer_id;
  if (ranked.length === 0) {
    return ok(
      `No agents found for ${scope}. An agent appears after its first call through the proxy.`,
      { customer_id: input.customer_id ?? null, since: input.since ?? null, agents: [] }
    );
  }

  const lines = ranked.map(({ agent, spentMicro }, i) => {
    const b = agent.budget;
    const budgetText =
      b === null
        ? "no budget set"
        : `budget ${formatUsd(b.limit_micro)} ${periodText(b.period)}, ${formatUsd(b.spent_micro)} used` +
          (percentOf(b.spent_micro, b.limit_micro) === undefined
            ? ""
            : ` (${percentOf(b.spent_micro, b.limit_micro)}%)`);
    return `${i + 1}. ${agent.agent_id} (${agent.customer_id}) is ${agent.state}: ${formatUsd(spentMicro)} spent ${describeSince(input.since)}; ${budgetText}.`;
  });
  const banished = ranked.filter((r) => r.agent.state === "banished").length;
  const summary =
    `${ranked.length} agent${ranked.length === 1 ? "" : "s"} for ${scope}, ranked by spend ${describeSince(input.since)}` +
    ` (${banished} banished):\n${lines.join("\n")}`;

  return ok(summary, {
    customer_id: input.customer_id ?? null,
    since: input.since ?? null,
    agents: ranked.map(({ agent, spentMicro, calls }, i) => ({
      rank: i + 1,
      agent_id: agent.agent_id,
      customer_id: agent.customer_id,
      state: agent.state,
      spent_usd: spentMicro / 1_000_000,
      calls,
      last_provider: agent.last_provider ?? null,
      last_model: agent.last_model ?? null,
      budget:
        agent.budget === null
          ? null
          : {
              limit_usd: agent.budget.limit_micro / 1_000_000,
              period: agent.budget.period,
              used_usd: agent.budget.spent_micro / 1_000_000,
              used_percent: percentOf(agent.budget.spent_micro, agent.budget.limit_micro) ?? null,
            },
    })),
  });
}

export async function spendReport(input: Input<typeof spendShape>, client: ExorcistClient): Promise<ToolResult> {
  const json = await client.request("GET", `/api/spend${query({ group_by: input.group_by, since: input.since })}`);
  const { rows } = readReply(spendResponse, json, "spend");

  const totalMicro = rows.reduce((sum, r) => sum + r.total_cost_micro, 0);
  const totalCalls = rows.reduce((sum, r) => sum + r.call_count, 0);
  const head = `Spend by ${input.group_by} ${describeSince(input.since)}: ${formatUsd(totalMicro)} in ${totalCalls} call${totalCalls === 1 ? "" : "s"}.`;
  const summary =
    rows.length === 0
      ? `${head} No calls recorded.`
      : `${head}\n${rows
          .map((r) => `- ${r.group_key}: ${formatUsd(r.total_cost_micro)} (${r.call_count} call${r.call_count === 1 ? "" : "s"})`)
          .join("\n")}`;

  return ok(summary, {
    group_by: input.group_by,
    since: input.since ?? null,
    total_usd: totalMicro / 1_000_000,
    total_calls: totalCalls,
    rows: rows.map((r) => ({
      [input.group_by === "agent" ? "agent_id" : "customer_id"]: r.group_key,
      cost_usd: r.total_cost_micro / 1_000_000,
      calls: r.call_count,
    })),
  });
}

export async function banishAgent(input: Input<typeof banishShape>, client: ExorcistClient): Promise<ToolResult> {
  const json = await client.request(
    "POST",
    agentPath(input.agent_id, "banish"),
    input.reason === undefined ? {} : { reason: input.reason }
  );
  const { agent } = readReply(agentStatusResponse, json, "banish");
  const why = input.reason === undefined ? "" : ` Reason: ${input.reason}.`;
  return ok(
    `${agent.agent_id} (${agent.customer_id}) is now ${agent.state}. Its calls are refused with HTTP 402 until it is resurrected.${why}`,
    { agent_id: agent.agent_id, customer_id: agent.customer_id, state: agent.state, reason: input.reason ?? null }
  );
}

export async function resurrectAgent(input: Input<typeof resurrectShape>, client: ExorcistClient): Promise<ToolResult> {
  const json = await client.request(
    "POST",
    agentPath(input.agent_id, "resurrect"),
    input.new_limit_usd === undefined ? {} : { new_limit_usd: input.new_limit_usd }
  );
  const { agent } = readReply(agentStatusResponse, json, "resurrect");
  const limit =
    input.new_limit_usd === undefined
      ? " Its budget is unchanged, so it may be banished again if it is still over the limit."
      : ` Its budget limit is now ${formatUsd(Math.round(input.new_limit_usd * 1_000_000))}.`;
  return ok(`${agent.agent_id} (${agent.customer_id}) is ${agent.state} again.${limit}`, {
    agent_id: agent.agent_id,
    customer_id: agent.customer_id,
    state: agent.state,
    new_limit_usd: input.new_limit_usd ?? null,
  });
}

export async function setBudget(input: Input<typeof budgetShape>, client: ExorcistClient): Promise<ToolResult> {
  const json = await client.request(
    "PUT",
    `/api/budgets/${input.scope}/${encodeURIComponent(input.id)}`,
    { limit_usd: input.limit_usd, period: input.period }
  );
  const { budget } = readReply(budgetResponse, json, "budget");
  return ok(
    `Budget for ${budget.scope} "${budget.id}" is now ${formatUsd(budget.limit_micro)} ${periodText(budget.period)}. ` +
      `${formatUsd(budget.spent_micro)} used so far, ${formatUsd(budget.remaining_micro)} remaining.`,
    {
      scope: budget.scope,
      id: budget.id,
      limit_usd: budget.limit_micro / 1_000_000,
      period: budget.period,
      used_usd: budget.spent_micro / 1_000_000,
      remaining_usd: budget.remaining_micro / 1_000_000,
    }
  );
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export interface ToolDefinition {
  name: string;
  description: string;
  /** Raw zod shape, as the MCP SDK expects for `inputSchema`. */
  shape: z.ZodRawShape;
  /** Validates `input`, runs the tool and never throws. */
  handler: (input: unknown, client: ExorcistClient) => Promise<ToolResult>;
}

function define<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  run: (input: Input<S>, client: ExorcistClient) => Promise<ToolResult>
): ToolDefinition {
  const schema = z.object(shape);
  return {
    name,
    description,
    shape,
    async handler(input, client) {
      const parsed = schema.safeParse(input ?? {});
      if (!parsed.success) {
        return fail(
          `Invalid input for ${name}: ${parsed.error.issues
            .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
            .join("; ")}`
        );
      }
      try {
        return await run(parsed.data, client);
      } catch (err) {
        if (err instanceof ExorcistError) return fail(err.message);
        return fail(`Unexpected error in ${name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };
}

export const tools: readonly ToolDefinition[] = [
  define(
    "who_is_haunting",
    "List agents ranked by spend, with their state (active or banished) and how much of their budget they have used. Optionally limit to one customer or a time window.",
    whoShape,
    whoIsHaunting
  ),
  define(
    "spend_report",
    "Total spend in USD grouped by agent or by customer, optionally since a given time.",
    spendShape,
    spendReport
  ),
  define(
    "banish_agent",
    "Banish an agent: all its further calls are refused with HTTP 402 until it is resurrected.",
    banishShape,
    banishAgent
  ),
  define(
    "resurrect_agent",
    "Bring a banished agent back to active, optionally setting a new limit for its own budget.",
    resurrectShape,
    resurrectAgent
  ),
  define(
    "set_budget",
    "Set the spending limit in USD for one agent or one customer, per day, per month or in total.",
    budgetShape,
    setBudget
  ),
];
