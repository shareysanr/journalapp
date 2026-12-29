import { generateKeyPairSync, sign, type KeyObject } from "crypto";
import {
  MCP_TOKEN_AUDIENCE,
  MCP_TOKEN_ISSUER,
  MCP_TOKEN_KEY_ID,
  MCP_TOKEN_SCOPE
} from "../src/utils/mcpToken";

export function createTestKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    privateKey,
    publicKeyBase64: publicKey.export({ format: "der", type: "spki" }).toString("base64")
  };
}

// Signs a valid token by default. Pass claims to change one, or undefined to drop it.
export function signTestMcpToken(privateKey: KeyObject, claims: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = [
    encode({ alg: "EdDSA", kid: MCP_TOKEN_KEY_ID }),
    encode({
      iss: MCP_TOKEN_ISSUER,
      aud: MCP_TOKEN_AUDIENCE,
      sub: "user-a",
      scope: MCP_TOKEN_SCOPE,
      iat: now,
      exp: now + 60,
      ...claims
    })
  ].join(".");
  return `${input}.${sign(null, Buffer.from(input), privateKey).toString("base64url")}`;
}
