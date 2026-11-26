import { formatClock } from "../lib/format";
import type { SeanceEvent } from "../types";

const LABEL: Record<SeanceEvent["kind"], string> = {
  banished: "BANISHED",
  resurrected: "RESURRECTED",
  budget: "BUDGET",
};

export function EventsPanel({ events }: { events: SeanceEvent[] }) {
  return (
    <section className="panel events-panel" aria-labelledby="events-title">
      <h2 id="events-title" className="panel-title">
        Latest events
      </h2>
      {events.length === 0 ? (
        <p className="muted">No banishments, resurrections or budget changes yet.</p>
      ) : (
        <ol className="events" role="log" aria-live="polite">
          {events.map((e) => (
            <li key={e.id} className="event">
              <div className="event-head">
                <span className={`badge badge-event-${e.kind}`}>{LABEL[e.kind]}</span>
                <time dateTime={e.at} className="num muted">
                  {formatClock(e.at)}
                </time>
              </div>
              <p className="event-text">{e.message}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
