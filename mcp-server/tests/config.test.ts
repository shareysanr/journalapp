import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadApiConfig, loadDevConfig, loadServerConfig } from "../src/config.js";

const { privateKey } = generateKeyPairSync("ed25519");
const env = {
  NODE_ENV: "development",
  MCP_DEV_USER_SUB: "user-a",
  CLARITY_API_URL: "http://127.0.0.1:3000",
  MCP_TOKEN_PRIVATE_KEY: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64")
};

describe("loadDevConfig", () => {
  it("accepts an explicit local development setup", () => {
    expect(loadDevConfig(env).devUserSub).toBe("user-a");
  });

  it.each(["production", "staging", "test", "", undefined])(
    "refuses to start when NODE_ENV is %s",
    (NODE_ENV) => {
      expect(() => loadDevConfig({ ...env, NODE_ENV })).toThrow("NODE_ENV=development");
    }
  );

  it.each([
    "https://api.example.com",
    "http://api:3000",
    "http://127.0.0.1.example.com",
    "http://localhost@example.com"
  ])("refuses the non-local API %s", (CLARITY_API_URL) => {
    expect(() => loadDevConfig({ ...env, CLARITY_API_URL })).toThrow("localhost");
  });

  it("requires a user", () => {
    expect(() => loadDevConfig({ ...env, MCP_DEV_USER_SUB: "" })).toThrow("MCP_DEV_USER_SUB");
  });
});

describe("loadApiConfig", () => {
  it("rejects a missing, invalid or non-Ed25519 key without repeating it", () => {
    const load = (MCP_TOKEN_PRIVATE_KEY?: string) => () =>
      loadApiConfig({ ...env, MCP_TOKEN_PRIVATE_KEY });
    expect(load()).toThrow("missing or invalid");
    expect(load("bad-key")).toThrow(/^(?!.*bad-key)/);
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    expect(load(rsa.export({ format: "der", type: "pkcs8" }).toString("base64"))).toThrow("Ed25519");
  });
});

describe("loadServerConfig", () => {
  const serverEnv: Record<string, string | undefined> = {
    ...env,
    NODE_ENV: "production",
    MCP_PUBLIC_URL: "https://mcp.example.com/mcp",
    COGNITO_USER_POOL_ID: "us-east-2_abc123",
    COGNITO_DOMAIN: "https://login.example.com",
    COGNITO_MCP_CLIENT_ID: "client"
  };

  it("derives the issuer and listens on localhost unless told otherwise", () => {
    const { host, port, oauth } = loadServerConfig(serverEnv);
    expect({ host, port }).toEqual({ host: "127.0.0.1", port: 3001 });
    expect(oauth.issuer).toBe("https://cognito-idp.us-east-2.amazonaws.com/us-east-2_abc123");
  });

  it.each([
    "MCP_PUBLIC_URL",
    "COGNITO_USER_POOL_ID",
    "COGNITO_DOMAIN",
    "COGNITO_MCP_CLIENT_ID",
    "CLARITY_API_URL",
    "MCP_TOKEN_PRIVATE_KEY"
  ])("refuses to start without %s", (name) => {
    expect(() => loadServerConfig({ ...serverEnv, [name]: undefined })).toThrow(name);
  });

  it.each([
    "http://mcp.example.com/mcp",
    "https://mcp.example.com/mcp/",
    "https://mcp.example.com",
    "https://mcp.example.com/mcp?x=1"
  ])("refuses the public URL %s", (MCP_PUBLIC_URL) => {
    expect(() => loadServerConfig({ ...serverEnv, MCP_PUBLIC_URL })).toThrow("MCP_PUBLIC_URL");
  });
});
