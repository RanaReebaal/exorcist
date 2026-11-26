/**
 * Server entry point.
 *
 * Opens the production SQLite database, creates the Hono app, and starts
 * listening on PORT (default 8787).
 *
 * WebSocket upgrades at /ws are handled by the `ws` package directly against
 * the raw Node HTTP server, keeping app.ts testable without a real server.
 */

import "./env.js"; // must stay first: loads .env before other modules read process.env
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { WebSocketServer } from "ws";
import { openDb } from "./ledger/db.js";
import { createApp } from "./app.js";
import { startReservationJanitor } from "./budget/guard.js";
import { registerStatic } from "./static.js";
import { hub } from "./ws.js";
import { assertMockMode, isHostedDemo, startHostedDemo } from "./hosted-demo.js";

const port = Number(process.env["PORT"] ?? 8787);
const hostedDemo = isHostedDemo(process.env);
if (hostedDemo) assertMockMode(process.env); // refuse to start against real providers

const db = openDb();
const { app } = createApp(db);
startReservationJanitor(db);

// Serve the built dashboard (packages/dashboard/dist) after all API routes.
// The relative path is the same from src/ (tsx) and dist/ (compiled).
const dashboardDist = fileURLToPath(new URL("../../dashboard/dist", import.meta.url));
if (registerStatic(app, dashboardDist)) {
  console.info(`[exorcist] serving dashboard from ${dashboardDist}`);
} else {
  console.info("[exorcist] dashboard not built (npm run build); API only");
}

const server = serve({ fetch: app.fetch, port, createServer }, (info) => {
  console.info(`[exorcist] listening on http://localhost:${info.port}`);
  if (hostedDemo) startHostedDemo(db, info.port);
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
