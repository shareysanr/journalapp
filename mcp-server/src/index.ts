// ENTRY POINT: runs the server with Cognito sign-in. Every request needs a token.
import { createApp } from "./app.js";
import { createOAuth } from "./auth.js";
import { loadServerConfig, LOOPBACK_HOSTS } from "./config.js";
import { createGetEntries } from "./data/journalEntries.js";
import { createServiceTokenSigner } from "./serviceToken.js";

const { apiUrl, privateKey, host, port, oauth } = loadServerConfig(process.env);

const app = createApp({
  host,
  ...createOAuth(oauth),
  getEntries: createGetEntries(apiUrl, createServiceTokenSigner(privateKey)),
  // Localhost is for health checks and local testing.
  allowedHosts: [oauth.publicUrl.hostname, ...LOOPBACK_HOSTS],
  allowedOrigins: ["claude.ai", "claude.com", ...LOOPBACK_HOSTS]
});

app.listen(port, host, (error) => {
  if (error) {
    console.error("Could not start the MCP server:", error.message);
    process.exit(1);
  }
  console.log(`Clarity MCP server listening on ${host}:${port} for ${oauth.publicUrl}`);
});
