import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import * as api from "./api";
import { backoffDelay } from "./lib/backoff";
import { initialState, reducer } from "./reducer";
import { parseServerMessage } from "./schemas";
import type { ActionResult } from "./types";

function wsUrl(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

/**
 * Loads the snapshot, listens on /ws and keeps the state in sync.
 * The socket reconnects with exponential backoff (1s to 30s); every
 * reconnect reloads the snapshot to catch events missed while it was down.
 */
export function useSeance() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [loadError, setLoadError] = useState<string | null>(null);
  const inflight = useRef(false);
  const needsReload = useRef(true);

  const reload = useCallback(async (): Promise<void> => {
    if (inflight.current) return;
    inflight.current = true;
    try {
      const snapshot = await api.loadSnapshot();
      dispatch({ type: "loaded", ...snapshot });
      needsReload.current = false;
      setLoadError(null);
    } catch (err) {
      setLoadError(api.errorMessage(err));
    } finally {
      inflight.current = false;
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let attempt = 0;
    let timer: number | undefined;
    let socket: WebSocket | null = null;

    const connect = (): void => {
      const ws = new WebSocket(wsUrl());
      socket = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close(); // effect was cleaned up while connecting (StrictMode)
          return;
        }
        attempt = 0;
        dispatch({ type: "connection", status: "open" });
        if (needsReload.current) void reload();
      };

      ws.onmessage = (e: MessageEvent<unknown>) => {
        if (typeof e.data !== "string") return;
        const message = parseServerMessage(e.data);
        if (message !== null) {
          dispatch({ type: "server-event", message, at: new Date().toISOString() });
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        needsReload.current = true;
        dispatch({ type: "connection", status: "closed" });
        timer = window.setTimeout(connect, backoffDelay(attempt));
        attempt += 1;
      };
    };

    void reload();
    connect();

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      // A socket still connecting closes itself in onopen, which avoids a console warning.
      if (socket !== null && socket.readyState !== WebSocket.CONNECTING) socket.close();
    };
  }, [reload]);

  const run = useCallback(async (fn: () => Promise<void>): Promise<ActionResult> => {
    try {
      await fn();
      return { ok: true };
    } catch (err) {
      return { ok: false, message: api.errorMessage(err) };
    }
  }, []);

  const banish = useCallback(
    (agentId: string) =>
      run(async () => {
        const agent = await api.banishAgent(agentId);
        dispatch({ type: "agent-synced", agent });
      }),
    [run]
  );

  const resurrect = useCallback(
    (agentId: string, newLimitUsd: number | undefined) =>
      run(async () => {
        const agent = await api.resurrectAgent(agentId, newLimitUsd);
        dispatch({ type: "agent-synced", agent });
        // A new limit also arrives as an agent.resurrected event; reload covers a dead socket.
        if (newLimitUsd !== undefined) void reload();
      }),
    [run, reload]
  );

  const saveBudget = useCallback(
    (input: api.BudgetInput) =>
      run(async () => {
        const budget = await api.putBudget(input);
        dispatch({ type: "budget-saved", budget, at: new Date().toISOString() });
      }),
    [run]
  );

  return { state, loadError, reload, banish, resurrect, saveBudget };
}
