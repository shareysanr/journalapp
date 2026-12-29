// MCP SERVER: the server's identity and its list of tools.
import { McpServer } from "@modelcontextprotocol/server";
import type { GetEntries } from "./data/journalEntries.js";
import { registerGetJournalEntries } from "./tools/getJournalEntries.js";

// Runs once per request (see app.ts), so keep it cheap.
export function createMcpServer(getEntries: GetEntries): McpServer {
  const server = new McpServer({ name: "clarity", version: "0.2.0" });

  registerGetJournalEntries(server, getEntries);

  return server;
}
