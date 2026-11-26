import type { AgentState, Budget } from "./schemas";

export type ActionResult = { ok: true } | { ok: false; message: string };

export type ConnectionStatus = "connecting" | "open" | "closed";

export interface LastCall {
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cost_micro: number;
}

export interface BanishInfo {
  /** Reason in USD terms. */
  summary: string;
  /** Spend counted against the limit at banish time. */
  spent_micro: number;
  at: string;
}

/** One ghost. `last_call` and `banish` only exist once seen over the WebSocket. */
export interface AgentView {
  agent_id: string;
  customer_id: string;
  state: AgentState;
  updated_at: string;
  spent_micro: number;
  call_count: number;
  /** Provider and model of the latest call; known from REST on load, then kept live. */
  last_provider: string | null;
  last_model: string | null;
  last_call: LastCall | null;
  banish: BanishInfo | null;
}

export type EventKind = "banished" | "resurrected" | "budget";

export interface SeanceEvent {
  id: number;
  /** When the dashboard received it. */
  at: string;
  kind: EventKind;
  agent_id: string | null;
  message: string;
}

export interface SeanceState {
  loaded: boolean;
  connection: ConnectionStatus;
  /** Stable order: server order on load, new agents appended. */
  agents: AgentView[];
  budgets: Budget[];
  /** Spend today per customer, micro-USD. */
  customerToday: Record<string, number>;
  /** Newest first, at most 20. */
  events: SeanceEvent[];
  nextEventId: number;
}
