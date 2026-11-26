import { formatPeriod, formatUsd } from "../lib/format";
import type { Budget } from "../schemas";

export interface TickerEntry {
  customer_id: string;
  today_micro: number;
  budget: Budget | undefined;
}

export function CustomerTicker({ entries }: { entries: TickerEntry[] }) {
  return (
    <section className="ticker" aria-label="Spend per customer today">
      {entries.length === 0 ? (
        <p className="muted">No customer has paid the spirits yet.</p>
      ) : (
        <ul className="ticker-list">
          {entries.map((e) => (
            <li key={e.customer_id} className="ticker-item">
              <span className="ticker-name">{e.customer_id}</span> has paid{" "}
              <strong className="num">{formatUsd(e.today_micro)}</strong> to the spirits today
              {e.budget !== undefined && (
                <span className="muted num">
                  {" "}
                  (budget {formatUsd(e.budget.limit_micro)} {formatPeriod(e.budget.period)})
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
