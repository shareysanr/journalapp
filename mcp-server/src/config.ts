// CONFIGURATION: reads and checks environment variables once, at startup.
import { createPrivateKey, type KeyObject } from "node:crypto";

type Env = Record<string, string | undefined>;

export const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

function requireEnv(env: Env, name: string): string {
  const value = env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export type ApiConfig = { apiUrl: URL; privateKey: KeyObject };

export function loadApiConfig(env: Env): ApiConfig {
  const apiUrl = new URL(requireEnv(env, "CLARITY_API_URL"));

  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey({
      key: Buffer.from(requireEnv(env, "MCP_TOKEN_PRIVATE_KEY"), "base64"),
      format: "der",
      type: "pkcs8"
    });
  } catch {
    // The original error is dropped so that it cannot expose key material.
    throw new Error('MCP_TOKEN_PRIVATE_KEY is missing or invalid. Run "npm run keys:generate"');
  }
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("MCP_TOKEN_PRIVATE_KEY must be an Ed25519 private key");
  }

  return { apiUrl, privateKey };
}

// Development mode has no login: every request acts as MCP_DEV_USER_SUB. It must
// be asked for explicitly, and it may only talk to an API on this machine.
export function loadDevConfig(env: Env): ApiConfig & { devUserSub: string } {
  if (env.NODE_ENV !== "development") {
    throw new Error("Development authentication requires NODE_ENV=development");
  }
  const devUserSub = requireEnv(env, "MCP_DEV_USER_SUB");
  const config = loadApiConfig(env);
  if (!LOOPBACK_HOSTS.includes(config.apiUrl.hostname)) {
    throw new Error("Development authentication may only use a Clarity API on localhost");
  }
  return { ...config, devUserSub };
}

export type OAuthConfig = {
  publicUrl: URL; // The exact address users enter in Claude
  issuer: string;
  cognitoDomain: URL;
  clientId: string;
};

export type ServerConfig = ApiConfig & { host: string; port: number; oauth: OAuthConfig };

export function loadServerConfig(env: Env): ServerConfig {
  const publicUrl = new URL(requireEnv(env, "MCP_PUBLIC_URL"));
  if (publicUrl.protocol !== "https:" && !LOOPBACK_HOSTS.includes(publicUrl.hostname)) {
    throw new Error("MCP_PUBLIC_URL must use https, except on localhost");
  }
  // Compared as text with the token's audience, so it must have one exact form.
  if (publicUrl.href !== `${publicUrl.origin}/mcp`) {
    throw new Error("MCP_PUBLIC_URL must end in /mcp, with nothing after it");
  }

  const poolId = requireEnv(env, "COGNITO_USER_POOL_ID");
  const region = /^([a-z0-9-]+)_[A-Za-z0-9]+$/.exec(poolId)?.[1];
  if (!region) {
    throw new Error("COGNITO_USER_POOL_ID must look like us-east-2_XXXXXXXXX");
  }

  const cognitoDomain = new URL(requireEnv(env, "COGNITO_DOMAIN"));
  if (cognitoDomain.protocol !== "https:") {
    throw new Error("COGNITO_DOMAIN must be an https URL");
  }

  const port = Number(env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be a port number");
  }

  return {
    ...loadApiConfig(env),
    host: env.HOST || "127.0.0.1",
    port,
    oauth: {
      publicUrl,
      issuer: `https://cognito-idp.${region}.amazonaws.com/${poolId}`,
      cognitoDomain,
      clientId: requireEnv(env, "COGNITO_MCP_CLIENT_ID")
    }
  };
}
