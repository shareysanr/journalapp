import { createHmac, generateKeyPairSync } from "crypto";
import { describe, expect, it } from "vitest";
import { claimsMcpIssuer, createMcpTokenVerifier } from "../src/utils/mcpToken";
import { createTestKeyPair, signTestMcpToken } from "./signTestMcpToken";

const { privateKey, publicKeyBase64 } = createTestKeyPair();
const verify = createMcpTokenVerifier(publicKeyBase64);
const now = Math.floor(Date.now() / 1000);

describe("createMcpTokenVerifier", () => {
  it("returns the user's sub for a valid token", () => {
    expect(verify(signTestMcpToken(privateKey))).toBe("user-a");
  });

  it("allows a small clock difference", () => {
    expect(verify(signTestMcpToken(privateKey, { iat: now + 10, exp: now + 70 }))).toBe("user-a");
  });

  it("rejects a token signed with another key", () => {
    expect(() => verify(signTestMcpToken(createTestKeyPair().privateKey))).toThrow();
  });

  it("rejects a token whose user was changed after signing", () => {
    const [header, , signature] = signTestMcpToken(privateKey).split(".");
    const [, otherPayload] = signTestMcpToken(privateKey, { sub: "user-b" }).split(".");
    expect(() => verify(`${header}.${otherPayload}.${signature}`)).toThrow();
  });

  it("rejects unsigned tokens and tokens signed using the public key as a secret", () => {
    const [, payload] = signTestMcpToken(privateKey).split(".");
    const header = (alg: string) =>
      Buffer.from(JSON.stringify({ alg, kid: "clarity-mcp-1" })).toString("base64url");
    expect(() => verify(`${header("none")}.${payload}.`)).toThrow();

    const input = `${header("HS256")}.${payload}`;
    const mac = createHmac("sha256", Buffer.from(publicKeyBase64, "base64")).update(input);
    expect(() => verify(`${input}.${mac.digest("base64url")}`)).toThrow();
  });

  it.each([
    ["expired", { iat: now - 120, exp: now - 60 }],
    ["without expiry", { exp: undefined }],
    ["without issue time", { iat: undefined }],
    ["long-lived", { exp: now + 3600 }],
    ["dated in the future", { iat: now + 3600, exp: now + 3660 }],
    ["that expires before it was issued", { iat: now + 25, exp: now + 20 }],
    ["for another audience", { aud: "other-api" }],
    ["from another issuer", { iss: "https://example.com" }],
    ["with another scope", { scope: "entries:write" }],
    ["without a user", { sub: undefined }],
    ["with an empty user", { sub: "" }]
  ])("rejects a token %s", (_name, claims) => {
    expect(() => verify(signTestMcpToken(privateKey, claims))).toThrow();
  });

  it("refuses keys that are not Ed25519", () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsa = publicKey.export({ format: "der", type: "spki" }).toString("base64");
    expect(() => createMcpTokenVerifier(rsa)).toThrow("Ed25519");
    expect(() => createMcpTokenVerifier("not a key")).toThrow();
  });
});

describe("claimsMcpIssuer", () => {
  it("recognizes only tokens that name the MCP issuer", () => {
    expect(claimsMcpIssuer(signTestMcpToken(privateKey))).toBe(true);
    expect(claimsMcpIssuer(signTestMcpToken(privateKey, { iss: "https://cognito" }))).toBe(false);
    expect(claimsMcpIssuer("not-a-token")).toBe(false);
    expect(claimsMcpIssuer("")).toBe(false);
  });
});
