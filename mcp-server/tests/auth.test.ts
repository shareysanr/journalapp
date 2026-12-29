// Sends HTTP requests to the app with tokens signed by a stand-in for Cognito.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createOAuth } from "../src/auth.js";

const MCP_URL = "https://mcp.example.com/mcp";
const ISSUER = "https://cognito-idp.us-east-2.amazonaws.com/us-east-2_test";
const SCOPE = `${MCP_URL}/entries.read`;
const oauth = {
  publicUrl: new URL(MCP_URL),
  issuer: ISSUER,
  cognitoDomain: new URL("https://login.example.com"),
  clientId: "claude-client"
};

const cognito = await generateKeyPair("RS256");
const attacker = await generateKeyPair("RS256");
const localKeys = createLocalJWKSet({
  keys: [{ ...(await exportJWK(cognito.publicKey)), kid: "k1", alg: "RS256", use: "sig" }]
});

let getKey: JWTVerifyGetKey;
const getEntries = vi.fn(async (_sub: string) => []);
let server: Server;
let origin: string;

// A valid token by default. Pass claims to change one, or undefined to drop it.
function signToken(claims: Record<string, unknown> = {}, key = cognito.privateKey) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: ISSUER,
    aud: MCP_URL,
    sub: "user-a",
    client_id: "claude-client",
    token_use: "access",
    scope: SCOPE,
    iat: now,
    exp: now + 3600,
    ...claims
  })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .sign(key);
}

function post(token?: string, headers: Record<string, string> = {}) {
  return fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "get_journal_entries",
        arguments: { startDate: "2026-12-01", endDate: "2026-12-07" }
      }
    })
  });
}

beforeAll(async () => {
  const app = createApp({
    host: "127.0.0.1",
    ...createOAuth(oauth, (...args) => getKey(...args)),
    getEntries,
    allowedOrigins: ["claude.ai"]
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  getKey = localKeys;
  getEntries.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterAll(() => {
  server.close();
});

describe("discovery", () => {
  it("answers a request without a token by saying where and how to sign in", async () => {
    const response = await post();
    expect(response.status).toBe(401);
    const challenge = response.headers.get("WWW-Authenticate")!;
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`scope="${SCOPE}"`);
    expect(challenge).toContain(
      'resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"'
    );
  });

  it("publishes metadata that points to Cognito", async () => {
    const response = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`);
    expect(await response.json()).toEqual({
      resource: MCP_URL,
      authorization_servers: [ISSUER],
      scopes_supported: [SCOPE],
      resource_name: "Clarity"
    });
  });

  it("answers health checks without a token", async () => {
    expect((await fetch(`${origin}/healthz`)).status).toBe(200);
  });
});

describe("access tokens", () => {
  it("reads entries as the user in the token", async () => {
    expect((await post(await signToken())).status).toBe(200);
    expect((await post(await signToken({ sub: "user-b" }))).status).toBe(200);
    expect(getEntries.mock.calls.map(([sub]) => sub)).toEqual(["user-a", "user-b"]);
  });

  it.each([
    ["expired", { exp: 1 }],
    ["without expiry", { exp: undefined }],
    ["for another server", { aud: "https://other.example.com/mcp" }],
    ["for our address with a trailing slash", { aud: `${MCP_URL}/` }],
    ["without an audience", { aud: undefined }],
    ["from another user pool", { iss: `${ISSUER}2` }],
    ["from another app client", { client_id: "web-client" }],
    ["that is an ID token", { token_use: "id" }],
    ["without a user", { sub: undefined }],
    ["with an empty user", { sub: "" }],
    [
      "from the web app",
      { aud: undefined, client_id: "web-client", scope: "aws.cognito.signin.user.admin" }
    ]
  ])("rejects a token %s", async (_name, claims) => {
    const response = await post(await signToken(claims));
    expect(response.status).toBe(401);
    expect(getEntries).not.toHaveBeenCalled();
  });

  it("rejects forged, unsigned and malformed tokens", async () => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const [, payload] = (await signToken()).split(".");
    for (const token of [
      await signToken({}, attacker.privateKey),
      `${encode({ alg: "none" })}.${payload}.`,
      "not-a-token"
    ]) {
      expect((await post(token)).status).toBe(401);
    }
    expect(getEntries).not.toHaveBeenCalled();
  });

  it.each([undefined, "https://other.example.com/mcp/entries.read"])(
    "refuses a token with scope %s",
    async (scope) => {
      const response = await post(await signToken({ scope }));
      expect(response.status).toBe(403);
      expect(response.headers.get("WWW-Authenticate")).toContain("insufficient_scope");
      expect(getEntries).not.toHaveBeenCalled();
    }
  );

  it("reports a server error, not a bad token, when Cognito's keys are unavailable", async () => {
    getKey = async () => {
      throw new TypeError("fetch failed");
    };
    const response = await post(await signToken());
    expect(response.status).toBe(500);
    expect(response.headers.get("WWW-Authenticate")).toBeNull();
    expect(getEntries).not.toHaveBeenCalled();
  });
});

describe("Origin header", () => {
  it("accepts Claude and refuses other websites, even with a valid token", async () => {
    const token = await signToken();
    expect((await post(token, { Origin: "https://claude.ai" })).status).toBe(200);
    expect((await post(token, { Origin: "https://evil.example" })).status).toBe(403);
  });
});
