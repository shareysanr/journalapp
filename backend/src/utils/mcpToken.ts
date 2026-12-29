import { createPublicKey } from "crypto";
import { JwtVerifier } from "aws-jwt-verify";
import { decomposeUnverifiedJwt } from "aws-jwt-verify/jwt";

// Short-lived tokens that the Clarity MCP server signs to read one user's entries.
// These values must match mcp-server/src/serviceToken.ts.
export const MCP_TOKEN_ISSUER = "https://clarity-mcp.internal";
export const MCP_TOKEN_AUDIENCE = "clarity-api";
export const MCP_TOKEN_SCOPE = "entries:read";
export const MCP_TOKEN_KEY_ID = "clarity-mcp-1";
const MAX_LIFETIME_SECONDS = 120;
const MAX_CLOCK_DIFFERENCE_SECONDS = 30;

// Reads the issuer WITHOUT checking the signature. Use it only to choose which
// verifier runs, never to trust the token.
export function claimsMcpIssuer(token: string): boolean {
  try {
    return decomposeUnverifiedJwt(token).payload.iss === MCP_TOKEN_ISSUER;
  } catch {
    return false;
  }
}

// Takes the base64 Ed25519 public key (SPKI DER). Returns a function that gives
// the user's Cognito sub, or throws if the token is not acceptable.
export function createMcpTokenVerifier(publicKeyBase64: string): (token: string) => string {
  const publicKey = createPublicKey({
    key: Buffer.from(publicKeyBase64, "base64"),
    format: "der",
    type: "spki"
  });
  if (publicKey.asymmetricKeyType !== "ed25519") {
    throw new Error("MCP_TOKEN_PUBLIC_KEY must be an Ed25519 public key");
  }

  const verifier = JwtVerifier.create({
    issuer: MCP_TOKEN_ISSUER,
    audience: MCP_TOKEN_AUDIENCE,
    // Required by the library but never fetched: the key is cached below and
    // verifySync does not make network requests.
    jwksUri: `${MCP_TOKEN_ISSUER}/jwks.json`
  });
  const { x } = publicKey.export({ format: "jwk" });
  verifier.cacheJwks({
    keys: [{ kty: "OKP", crv: "Ed25519", x: x!, kid: MCP_TOKEN_KEY_ID, use: "sig", alg: "EdDSA" }]
  });

  return (token) => {
    // Checks signature, issuer, audience and expiry (when present).
    const { sub, scope, iat, exp } = verifier.verifySync(token);

    if (typeof sub !== "string" || sub.length === 0) {
      throw new Error("MCP token has no subject");
    }
    if (scope !== MCP_TOKEN_SCOPE) {
      throw new Error("MCP token has the wrong scope");
    }
    if (
      typeof iat !== "number" ||
      typeof exp !== "number" ||
      exp <= iat ||
      exp - iat > MAX_LIFETIME_SECONDS
    ) {
      throw new Error("MCP token must be short-lived");
    }
    // Otherwise a token dated in the future would stay valid until then.
    if (iat > Date.now() / 1000 + MAX_CLOCK_DIFFERENCE_SECONDS) {
      throw new Error("MCP token is dated in the future");
    }
    return sub;
  };
}
