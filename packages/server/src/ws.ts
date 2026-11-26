/**
 * WebSocket hub.
 *
 * Keeps a set of connected WebSocket clients and broadcasts JSON events.
 * The hub is framework-agnostic: it stores raw WebSocket objects from the
 * @hono/node-server WSContext so the same module works with the Hono upgrade
 * handler without circular dependencies.
 */

export interface WsClient {
  send(data: string): void;
  readyState: number;
  close?(): void;
}

/** OPEN state constant (matches WebSocket.OPEN = 1). */
const WS_OPEN = 1;

class WsHub {
  private readonly clients = new Set<WsClient>();

  add(client: WsClient): void {
    this.clients.add(client);
  }

  remove(client: WsClient): void {
    this.clients.delete(client);
  }

  /**
   * Broadcast an event to all connected, open clients.
   * Clients that have closed since the last broadcast are pruned.
   */
  broadcast(event: string, payload: unknown): void {
    const message = JSON.stringify({ event, payload });
    for (const client of this.clients) {
      if (client.readyState === WS_OPEN) {
        try {
          client.send(message);
        } catch {
          // Client dropped; will be pruned on next broadcast or close event.
        }
      } else {
        this.clients.delete(client);
      }
    }
  }

  /** Close every client. Dashboards reconnect and reload their snapshot. */
  closeAll(): void {
    for (const client of [...this.clients]) {
      try {
        client.close?.();
      } catch {
        // Already gone.
      }
    }
  }

  get size(): number {
    return this.clients.size;
  }
}

/** Singleton hub shared across the app. */
export const hub = new WsHub();
