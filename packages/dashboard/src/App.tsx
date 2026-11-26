import { useMemo, useState } from "react";
import { BudgetEditor } from "./components/BudgetEditor";
import type { EditorRequest } from "./components/BudgetEditor";
import { CustomerTicker } from "./components/CustomerTicker";
import type { TickerEntry } from "./components/CustomerTicker";
import { EventsPanel } from "./components/EventsPanel";
import { GhostCard } from "./components/GhostCard";
import type { Budget, Scope } from "./schemas";
import { useSeance } from "./useSeance";

function findBudget(budgets: Budget[], scope: Scope, id: string): Budget | undefined {
  return budgets.find((b) => b.scope === scope && b.id === id);
}

export default function App() {
  const { state, loadError, reload, banish, resurrect, saveBudget } = useSeance();
  const [editor, setEditor] = useState<EditorRequest | null>(null);

  const tickerEntries = useMemo<TickerEntry[]>(() => {
    const ids = new Set<string>(Object.keys(state.customerToday));
    for (const a of state.agents) ids.add(a.customer_id);
    for (const b of state.budgets) if (b.scope === "customer") ids.add(b.id);
    return [...ids]
      .map((customer_id) => ({
        customer_id,
        today_micro: state.customerToday[customer_id] ?? 0,
        budget: findBudget(state.budgets, "customer", customer_id),
      }))
      .sort((a, b) => b.today_micro - a.today_micro || a.customer_id.localeCompare(b.customer_id));
  }, [state.agents, state.budgets, state.customerToday]);

  const agentIds = useMemo(() => state.agents.map((a) => a.agent_id), [state.agents]);
  const customerIds = useMemo(() => tickerEntries.map((e) => e.customer_id), [tickerEntries]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <h1 className="title">Exorcist</h1>
          <p className="tagline">séance dashboard: who is spending, and who is about to be banished</p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setEditor({ scope: "agent", id: "" })}
        >
          Set budget
        </button>
      </header>

      <CustomerTicker entries={tickerEntries} />

      <div role="status" className="status-region">
        {state.connection === "closed" && (
          <p className="banner">The spirits are silent, reconnecting…</p>
        )}
      </div>

      {loadError !== null && (
        <div className="notice" role="alert">
          <span>Could not load the séance: {loadError}</span>
          <button type="button" className="btn" onClick={() => void reload()}>
            Try again
          </button>
        </div>
      )}

      <div className="layout">
        <main>
          <h2 className="panel-title">Ghosts</h2>
          {!state.loaded ? (
            loadError === null && <p className="muted">Summoning the spirits…</p>
          ) : state.agents.length === 0 ? (
            <div className="panel empty">
              <p>No ghosts yet. An agent appears here after its first call through the proxy.</p>
              <p className="muted">
                Send a request to <code>POST /v1/chat</code> with an <code>agent_id</code>, or run the
                demo agents.
              </p>
            </div>
          ) : (
            <ul className="ghost-grid">
              {state.agents.map((agent) => (
                <li key={agent.agent_id}>
                  <GhostCard
                    agent={agent}
                    budget={findBudget(state.budgets, "agent", agent.agent_id)}
                    onBanish={banish}
                    onResurrect={resurrect}
                    onEditBudget={(id) => setEditor({ scope: "agent", id })}
                  />
                </li>
              ))}
            </ul>
          )}
        </main>

        <aside>
          <EventsPanel events={state.events} />
        </aside>
      </div>

      <BudgetEditor
        request={editor}
        budgets={state.budgets}
        agentIds={agentIds}
        customerIds={customerIds}
        onSave={saveBudget}
        onClose={() => setEditor(null)}
      />
    </div>
  );
}
