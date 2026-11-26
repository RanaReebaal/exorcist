import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { BudgetInput } from "../api";
import { parseUsdInput } from "../lib/format";
import type { Budget, Period, Scope } from "../schemas";
import type { ActionResult } from "../types";

export interface EditorRequest {
  scope: Scope;
  /** Empty when creating a new budget. */
  id: string;
}

interface Props {
  request: EditorRequest | null;
  budgets: Budget[];
  agentIds: string[];
  customerIds: string[];
  onSave: (input: BudgetInput) => Promise<ActionResult>;
  onClose: () => void;
}

/** Modal built on <dialog>: focus trap, Esc to close and a backdrop come from the browser. */
export function BudgetEditor({ request, ...rest }: Props) {
  if (request === null) return null;
  return <EditorDialog request={request} {...rest} />;
}

function EditorDialog({
  request,
  budgets,
  agentIds,
  customerIds,
  onSave,
  onClose,
}: Props & { request: EditorRequest }) {
  const uid = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const existing = budgets.find((b) => b.scope === request.scope && b.id === request.id);

  const [scope, setScope] = useState<Scope>(request.scope);
  const [id, setId] = useState(request.id);
  const [limit, setLimit] = useState(existing === undefined ? "" : String(existing.limit_micro / 1_000_000));
  const [period, setPeriod] = useState<Period>(existing?.period ?? "day");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) dialog.showModal();
  }, []);

  const knownIds = scope === "agent" ? agentIds : customerIds;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = id.trim();
    if (trimmed === "") {
      setError("Enter the agent or customer id.");
      return;
    }
    const parsed = parseUsdInput(limit);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    setSaving(true);
    setError(null);
    const result = await onSave({ scope, id: trimmed, limit_usd: parsed.value, period });
    setSaving(false);
    if (result.ok) dialogRef.current?.close();
    else setError(result.message);
  }

  return (
    <dialog
      ref={dialogRef}
      className="modal"
      aria-labelledby={`${uid}-title`}
      onClose={onClose}
      onClick={(e) => {
        // A click on the backdrop targets the <dialog> element itself.
        if (e.target === dialogRef.current) dialogRef.current?.close();
      }}
    >
      <form className="modal-body" onSubmit={handleSubmit} noValidate>
        <h2 id={`${uid}-title`} className="panel-title">
          {existing === undefined ? "Set a budget" : "Edit budget"}
        </h2>

        <label className="field" htmlFor={`${uid}-scope`}>
          <span>Applies to</span>
          <select
            id={`${uid}-scope`}
            value={scope}
            onChange={(e) => setScope(e.target.value === "customer" ? "customer" : "agent")}
          >
            <option value="agent">An agent</option>
            <option value="customer">A customer</option>
          </select>
        </label>

        <label className="field" htmlFor={`${uid}-id`}>
          <span>{scope === "agent" ? "Agent id" : "Customer id"}</span>
          <input
            id={`${uid}-id`}
            list={`${uid}-ids`}
            value={id}
            onChange={(e) => setId(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <datalist id={`${uid}-ids`}>
            {knownIds.map((k) => (
              <option key={k} value={k} />
            ))}
          </datalist>
        </label>

        <label className="field" htmlFor={`${uid}-limit`}>
          <span>Limit in USD</span>
          <input
            id={`${uid}-limit`}
            inputMode="decimal"
            placeholder="e.g. 5 or 0.25"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            autoComplete="off"
          />
        </label>

        <label className="field" htmlFor={`${uid}-period`}>
          <span>Period</span>
          <select
            id={`${uid}-period`}
            value={period}
            onChange={(e) => {
              const v = e.target.value;
              setPeriod(v === "month" ? "month" : v === "total" ? "total" : "day");
            }}
          >
            <option value="day">Per day</option>
            <option value="month">Per month</option>
            <option value="total">In total</option>
          </select>
        </label>

        {error !== null && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <div className="button-row modal-actions">
          <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? "Saving…" : "Save budget"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
