import { useId, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { formatPercent, formatPeriod, formatTokens, formatUsd, parseUsdInput } from "../lib/format";
import { glowRatio, ghostStatus } from "../lib/glow";
import type { Budget } from "../schemas";
import type { ActionResult, AgentView } from "../types";
import { GhostSvg } from "./GhostSvg";

interface Props {
  agent: AgentView;
  /** The agent's own budget, if any. */
  budget: Budget | undefined;
  onBanish: (agentId: string) => Promise<ActionResult>;
  onResurrect: (agentId: string, newLimitUsd: number | undefined) => Promise<ActionResult>;
  onEditBudget: (agentId: string) => void;
}

export function GhostCard({ agent, budget, onBanish, onResurrect, onEditBudget }: Props) {
  const uid = useId();
  const [pending, setPending] = useState<"banish" | "resurrect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limitText, setLimitText] = useState("");

  const status = ghostStatus(agent.state, budget);
  const ratio = budget === undefined ? 0 : glowRatio(budget.spent_micro, budget.limit_micro);
  const banished = status === "banished";
  const lastCall = agent.last_call;

  async function handleBanish() {
    setPending("banish");
    setError(null);
    const result = await onBanish(agent.agent_id);
    setPending(null);
    if (!result.ok) setError(result.message);
  }

  async function handleResurrect(e: FormEvent) {
    e.preventDefault();
    let limit: number | undefined;
    if (limitText.trim() !== "") {
      const parsed = parseUsdInput(limitText);
      if (!parsed.ok) {
        setError(parsed.message);
        return;
      }
      limit = parsed.value;
    }
    setPending("resurrect");
    setError(null);
    const result = await onResurrect(agent.agent_id, limit);
    setPending(null);
    if (result.ok) setLimitText("");
    else setError(result.message);
  }

  return (
    <article
      className="ghost-card"
      data-status={status}
      data-budget={budget === undefined ? "none" : "set"}
      style={{ "--glow": ratio } as CSSProperties}
      aria-labelledby={`${uid}-name`}
    >
      <div className="ghost-art">
        <GhostSvg status={status} />
        {banished && (
          <div className="stamp" aria-hidden="true">
            BANISHED
          </div>
        )}
      </div>

      <div className="ghost-info">
        <h3 id={`${uid}-name`} className="ghost-name">
          {agent.agent_id}
        </h3>
        <p className="badges">
          <span className={`badge badge-${status}`}>{status}</span>
          {budget === undefined && <span className="badge badge-muted">no budget</span>}
        </p>

        <dl className="facts">
          <div>
            <dt>Customer</dt>
            <dd>{agent.customer_id}</dd>
          </div>
          <div>
            <dt>Model</dt>
            <dd>
              {agent.last_model === null ? (
                <span className="muted">not seen yet</span>
              ) : (
                `${agent.last_model}${agent.last_provider === null ? "" : ` (${agent.last_provider})`}`
              )}
            </dd>
          </div>
          <div>
            <dt>Spent</dt>
            <dd className="num">{formatUsd(agent.spent_micro)}</dd>
          </div>
          <div>
            <dt>Budget</dt>
            <dd className="num">
              {budget === undefined ? (
                <span className="muted">none set</span>
              ) : (
                <>
                  {formatUsd(budget.limit_micro)} {formatPeriod(budget.period)}
                  {budget.period !== "total" && (
                    <span className="muted"> (used {formatUsd(budget.spent_micro)})</span>
                  )}
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Calls</dt>
            <dd className="num">{formatTokens(agent.call_count)}</dd>
          </div>
          {lastCall !== null && (
            <div>
              <dt>Last call</dt>
              <dd className="num">
                {formatTokens(lastCall.input_tokens)} in / {formatTokens(lastCall.output_tokens)} out
                tokens, {formatUsd(lastCall.cost_micro)}
              </dd>
            </div>
          )}
        </dl>

        {budget !== undefined && (
          <div className="meter-wrap">
            <div
              className="meter"
              role="progressbar"
              aria-label={`Budget used by ${agent.agent_id}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.floor(ratio * 100)}
            >
              <div className="meter-fill" style={{ width: `${ratio * 100}%` }} />
            </div>
            <span className="num meter-label">{formatPercent(ratio)} of budget</span>
          </div>
        )}

        {banished && (
          <div className="banish-detail">
            {agent.banish === null ? (
              <p>Banished before this page opened. The reason is only shown for live events.</p>
            ) : (
              <>
                <p>
                  <strong>Reason:</strong> {agent.banish.summary}
                </p>
                <p className="num">
                  <strong>Spent against the limit:</strong> {formatUsd(agent.banish.spent_micro)}
                </p>
              </>
            )}
          </div>
        )}

        {banished ? (
          <form className="actions" onSubmit={handleResurrect} noValidate>
            <label className="field" htmlFor={`${uid}-limit`}>
              <span>New limit in USD (optional)</span>
              <input
                id={`${uid}-limit`}
                inputMode="decimal"
                autoComplete="off"
                placeholder={budget === undefined ? "e.g. 1" : `now ${formatUsd(budget.limit_micro)}`}
                value={limitText}
                onChange={(e) => setLimitText(e.target.value)}
                aria-describedby={`${uid}-limit-hint`}
              />
            </label>
            <p id={`${uid}-limit-hint`} className="hint">
              Replaces this agent's budget limit and keeps its period.
              {budget !== undefined && ratio >= 0.8 && " It is near its limit, so raise it or the next call may banish it again."}
            </p>
            <div className="button-row">
              <button type="submit" className="btn btn-primary" disabled={pending !== null}>
                {pending === "resurrect" ? "Resurrecting…" : "Resurrect"}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onEditBudget(agent.agent_id)}
              >
                Edit budget
              </button>
            </div>
          </form>
        ) : (
          <div className="actions">
            <div className="button-row">
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleBanish}
                disabled={pending !== null}
              >
                {pending === "banish" ? "Banishing…" : "Banish"}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onEditBudget(agent.agent_id)}
              >
                {budget === undefined ? "Set budget" : "Edit budget"}
              </button>
            </div>
          </div>
        )}

        {error !== null && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </article>
  );
}
