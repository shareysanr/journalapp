// TRANSPORT LAYER: how messages reach the MCP server. Nothing here knows about journals.
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { ErrorRequestHandler, Express, RequestHandler } from "express";
import type { GetEntries } from "./data/journalEntries.js";
import { createMcpServer } from "./server.js";

export type AppOptions = {
  host: string;
  // Must set req.auth, including extra.sub (the user's Cognito sub), or reject the
  // request. It has no default, so the server cannot start without choosing one.
  authenticate: RequestHandler;
  getEntries: GetEntries;
  // Public OAuth documents. Left out in development mode, which has no login.
  metadata?: RequestHandler;
  // Hostnames accepted in the Host and Origin headers. Default: localhost only.
  allowedHosts?: string[];
  allowedOrigins?: string[];
};

// Express's own handler would log the error with the request body in it, which
// anyone can send without signing in. This logs and returns neither.
const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
  const isClientError = error?.status >= 400 && error?.status < 500;
  const status: number = isClientError ? error.status : 500;
  console.error("Request failed:", status, error?.type ?? error?.name);
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.status(status).json({
    jsonrpc: "2.0",
    error: isClientError
      ? { code: -32600, message: "Invalid request" }
      : { code: -32603, message: "Internal error" },
    id: null
  });
};

export function createApp(options: AppOptions): Express {
  const { host, authenticate, getEntries, metadata, allowedHosts, allowedOrigins } = options;

  // createMcpHandler implements Streamable HTTP. It builds a new MCP server for
  // each request and keeps no session, which is what makes this stateless.
  // toNodeHandler adapts it to Express, and passes req.auth on to the tools.
  const mcpHandler = toNodeHandler(createMcpHandler(() => createMcpServer(getEntries)));

  // An Express app with JSON parsing. It also rejects requests with an unexpected
  // Host or Origin header, so that a website open in your browser cannot call
  // this server.
  const app = createMcpExpressApp({ host, allowedHosts, allowedOrigins });

  // For deployment checks. It says only that the server is running.
  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  if (metadata) {
    app.use(metadata);
  }

  app.all("/mcp", authenticate, (req, res) => {
    // The SDK would run all messages in a batch at once, up to 100 tool calls.
    if (Array.isArray(req.body)) {
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32600, message: "Send one message per request, not a batch" },
        id: null
      });
      return;
    }
    // Express has already parsed the body, so pass it along.
    void mcpHandler(req, res, req.body);
  });

  app.use(handleError);

  return app;
}
