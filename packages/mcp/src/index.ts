#!/usr/bin/env node
/**
 * Exorcist MCP server (stdio).
 *
 * Reads EXORCIST_URL (default http://localhost:8787) and exposes the tools in
 * tools.ts. stdout belongs to the MCP protocol, so all logging goes to stderr.
 * Starting while the Exorcist server is down is fine: each tool call reports
 * "cannot reach the server" instead of crashing.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { ExorcistClient } from "./client.js";
import { tools } from "./tools.js";

function createMcpServer(client: ExorcistClient): McpServer {
  const server = new McpServer({ name: "exorcist", version: "0.1.0" });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.shape },
      (args: unknown) => tool.handler(args, client)
    );
  }
  return server;
}

async function main(): Promise<void> {
  const client = new ExorcistClient({ baseUrl: process.env["EXORCIST_URL"] });
  const server = createMcpServer(client);
  await server.connect(new StdioServerTransport());
  console.error(`[exorcist-mcp] ready, talking to ${client.baseUrl}`);
}

main().catch((err: unknown) => {
  console.error(`[exorcist-mcp] failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
