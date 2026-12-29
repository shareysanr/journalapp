// SERVICE TOKEN: how this server proves to the Clarity API which user it acts for.
import type { KeyObject } from "node:crypto";
import { SignJWT } from "jose";

// These values must match backend/src/utils/mcpToken.ts.
const ISSUER = "https://clarity-mcp.internal"; // A name, not a real address.
const AUDIENCE = "clarity-api";
const SCOPE = "entries:read";
const KEY_ID = "clarity-mcp-1";
const LIFETIME = "60s";

export type SignServiceToken = (userSub: string) => Promise<string>;

// Only this server has the private key. The API has the public key, which can
// check a signature but cannot create one.
export function createServiceTokenSigner(privateKey: KeyObject): SignServiceToken {
  return (userSub) =>
    new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: "EdDSA", kid: KEY_ID })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject(userSub)
      .setIssuedAt()
      .setExpirationTime(LIFETIME)
      .sign(privateKey);
}
