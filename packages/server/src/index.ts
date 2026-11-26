/**
 * Server entry point.
 *
 * Opens the production SQLite database, creates the Hono app, and starts
 * listening on PORT (default 8787).
 *
 * WebSocket upgrades at /ws are handled by the `ws` package directly against
 * the raw Node HTTP server, keeping app.ts testable without a real server.
 */

import { createServer } from "node:http";
import { serve } from "@hono/node-server";
import { WebSocketServer } from "ws";
import { openDb } from "./ledger/db.js";
import { createApp } from "./app.js";
import { startReservationJanitor } from "./budget/guard.js";
import { hub } from "./ws.js";

const port = Number(process.env["PORT"] ?? 8787);

const db = openDb();
const { app } = createApp(db);
startReservationJanitor(db);

const server = serve({ fetch: app.fetch, port, createServer }, (info) => {
  console.info(`[exorcist] listening on http://localhost:${info.port}`);
});

// Attach WebSocket server for the /ws endpoint.
// The wss handles only Upgrade requests whose URL starts with /ws.
const wss = new WebSocketServer({ noServer: true });

(server as ReturnType<typeof createServer>).on("upgrade", (req, socket, head) => {
  if (req.url === "/ws") {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  } else {
    socket.destroy();
  }
});

wss.on("connection", (ws) => {
  hub.add(ws);
  ws.on("close", () => hub.remove(ws));
  ws.on("error", () => hub.remove(ws));
});
