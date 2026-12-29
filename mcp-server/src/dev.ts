// DEVELOPMENT ENTRY POINT: runs the server on this machine, without login.
// tsconfig.build.json leaves this file out, so it does not exist in dist/.
import type { RequestHandler } from "express";
import { createApp } from "./app.js";
import { loadDevConfig } from "./config.js";
import { createGetEntries } from "./data/journalEntries.js";
import { createServiceTokenSigner } from "./serviceToken.js";

// Fixed on purpose: without login, only this machine may connect.
const HOST = "127.0.0.1";
const PORT = 3001;

const { apiUrl, privateKey, devUserSub } = loadDevConfig(process.env);

// Stands in for OAuth: every request acts as one test user.
const authenticate: RequestHandler = (req, _res, next) => {
  req.auth = { token: "development", clientId: "development", scopes: [], extra: { sub: devUserSub } };
  next();
};

const app = createApp({
  host: HOST,
  authenticate,
  getEntries: createGetEntries(apiUrl, createServiceTokenSigner(privateKey))
});

app.listen(PORT, HOST, (error) => {
  if (error) {
    console.error("Could not start the MCP server:", error.message);
    process.exit(1);
  }
  console.log(`Clarity MCP server (development, no login) on http://${HOST}:${PORT}/mcp`);
});
