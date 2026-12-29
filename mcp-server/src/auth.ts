// AUTHENTICATION: checks the Cognito access token that comes with each request.
import {
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthMetadataRouter,
  requireBearerAuth,
  type OAuthTokenVerifier
} from "@modelcontextprotocol/express";
import { OAuthError, OAuthErrorCode } from "@modelcontextprotocol/server";
import type { RequestHandler } from "express";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import type { OAuthConfig } from "./config.js";

// True when the token could not be checked, as opposed to being bad. The user's
// sign-in may be fine, so these must not become a 401.
function isKeyLookupFailure(error: unknown): boolean {
  return (
    !(error instanceof errors.JOSEError) || // network errors
    error instanceof errors.JWKSTimeout ||
    error instanceof errors.JWKSInvalid ||
    error.code === "ERR_JOSE_GENERIC" // Cognito did not answer 200 with JSON
  );
}

function createVerifier(config: OAuthConfig, getKey: JWTVerifyGetKey): OAuthTokenVerifier {
  return {
    async verifyAccessToken(token) {
      const invalid = () => new OAuthError(OAuthErrorCode.InvalidToken, "Invalid access token");

      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, getKey, {
          algorithms: ["RS256"],
          issuer: config.issuer,
          audience: config.publicUrl.href,
          requiredClaims: ["sub", "exp"]
        }));
      } catch (error) {
        if (isKeyLookupFailure(error)) {
          console.error("Could not get Cognito's signing keys:", (error as Error).message);
          throw new OAuthError(OAuthErrorCode.ServerError, "Could not check the access token");
        }
        throw invalid();
      }

      // Tokens from the same user pool but another app client are not for us.
      if (payload.token_use !== "access" || payload.client_id !== config.clientId || !payload.sub) {
        throw invalid();
      }

      return {
        token,
        clientId: config.clientId,
        scopes: typeof payload.scope === "string" ? payload.scope.split(" ") : [],
        expiresAt: payload.exp,
        resource: config.publicUrl,
        extra: { sub: payload.sub }
      };
    }
  };
}

// getKey finds Cognito's public signing keys. Tests pass their own.
export function createOAuth(
  config: OAuthConfig,
  getKey: JWTVerifyGetKey = createRemoteJWKSet(new URL(`${config.issuer}/.well-known/jwks.json`))
): { authenticate: RequestHandler; metadata: RequestHandler } {
  // Cognito ties a token to our URL only if the scope belongs to that same URL.
  const scope = `${config.publicUrl.href}/entries.read`;

  return {
    // Without a valid token this answers 401 and says where to find the metadata below.
    authenticate: requireBearerAuth({
      verifier: createVerifier(config, getKey),
      requiredScopes: [scope],
      expectedResource: config.publicUrl,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(config.publicUrl)
    }),

    // Public documents that tell clients to sign in with Cognito, and with which scope.
    // Do not add offline_access: Cognito refuses it, and sends refresh tokens anyway.
    metadata: mcpAuthMetadataRouter({
      resourceServerUrl: config.publicUrl,
      resourceName: "Clarity",
      scopesSupported: [scope],
      oauthMetadata: {
        issuer: config.issuer,
        authorization_endpoint: new URL("/oauth2/authorize", config.cognitoDomain).href,
        token_endpoint: new URL("/oauth2/token", config.cognitoDomain).href,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"]
      }
    })
  };
}
