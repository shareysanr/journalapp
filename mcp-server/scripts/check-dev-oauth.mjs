// Checks that the development Cognito pool issues tokens that MCP can use.
// Open http://localhost:8765 and sign in once: the browser then goes through every
// case by itself. Prints token claims, never tokens or codes.
//
//   node --env-file=.env.cognito-dev scripts/check-dev-oauth.mjs
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";

const {
  COGNITO_USER_POOL_ID: poolId,
  COGNITO_DOMAIN: domain,
  COGNITO_MCP_CLIENT_ID: clientId,
  COGNITO_WEB_CLIENT_ID: webClientId,
  DEV_USER_PASSWORD: password
} = process.env;
const region = poolId.split("_")[0];
const issuer = `https://cognito-idp.${region}.amazonaws.com/${poolId}`;
const jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
const USER = "mcp-user-a@example.com";
const CALLBACK = "http://localhost:8765/callback";
const LOCAL = "http://127.0.0.1:3001/mcp";
const HTTPS = "https://mcp-dev.example.com/mcp";
const WAIT_FOR_SIGN_IN_MS = 30 * 60 * 1000;

let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`);
}
const note = (name, detail) => console.log(`INFO  ${name}  [${detail}]`);

async function requestToken(params) {
  const response = await fetch(`${domain}/oauth2/token`, {
    method: "POST",
    body: new URLSearchParams({ client_id: clientId, ...params }),
    signal: AbortSignal.timeout(10_000)
  });
  return { status: response.status, body: await response.json() };
}

async function checkAccessToken(name, token, resource) {
  // Checks the signature, issuer, expiry and audience, as the MCP server will.
  const { payload } = await jwtVerify(token, jwks, { issuer, audience: resource });
  check(`${name}: signature, issuer and audience`, payload.aud === resource, `aud=${payload.aud}`);
  check(`${name}: client_id`, payload.client_id === clientId);
  check(`${name}: token_use`, payload.token_use === "access", payload.token_use);
  check(`${name}: scope`, payload.scope === `${resource}/entries.read`, payload.scope);
  check(`${name}: lifetime`, payload.exp - payload.iat === 3600, `${payload.exp - payload.iat}s`);
  return payload;
}

let userSub;
const cases = [
  {
    name: "Local URL",
    resource: LOCAL,
    async finish(exchange) {
      const { status, body } = await exchange({ resource: LOCAL });
      check("Local URL: code exchange with resource sent", status === 200, `${status} ${body.error ?? ""}`);
      userSub = (await checkAccessToken("Local URL", body.access_token, LOCAL)).sub;
      note("Local URL: ID token returned", Boolean(body.id_token));

      const refreshed = await requestToken({
        grant_type: "refresh_token",
        refresh_token: body.refresh_token,
        resource: LOCAL
      });
      check("Refresh", refreshed.status === 200, `${refreshed.status} ${refreshed.body.error ?? ""}`);
      await checkAccessToken("Refresh", refreshed.body.access_token, LOCAL);
      const next = refreshed.body.refresh_token;
      check("Refresh: returns a new refresh token", Boolean(next) && next !== body.refresh_token);
    }
  },
  {
    name: "HTTPS URL",
    resource: HTTPS,
    async finish(exchange) {
      const { status, body } = await exchange({ resource: HTTPS });
      check("HTTPS URL: code exchange", status === 200, `${status} ${body.error ?? ""}`);
      await checkAccessToken("HTTPS URL", body.access_token, HTTPS);
    }
  },
  {
    name: "No resource",
    async finish(exchange) {
      const { body } = await exchange({});
      const { aud } = decodeJwt(body.access_token);
      check("No resource: token has no matching audience", aud !== LOCAL, `aud=${aud}`);
    }
  },
  {
    name: "Wrong verifier",
    resource: LOCAL,
    async finish(exchange) {
      const { status, body } = await exchange({ code_verifier: randomBytes(32).toString("base64url") });
      check("Wrong PKCE verifier is refused", status === 400, `${status} ${body.error}`);
    }
  },
  {
    name: "Missing verifier",
    resource: LOCAL,
    async finish(exchange) {
      const { status, body } = await exchange({ code_verifier: "" });
      check("Missing PKCE verifier is refused", status === 400, `${status} ${body.error}`);
    }
  },
  {
    name: "No PKCE",
    resource: LOCAL,
    pkce: false,
    async finish(exchange) {
      const { status } = await exchange({ code_verifier: "" });
      note("Sign-in without any PKCE", status === 200 ? "Cognito allows it" : `refused, ${status}`);
    }
  }
];

// The web app's client signs in through the API, like backend/src/routes/auth.routes.ts.
async function checkWebClient() {
  const { stdout } = await promisify(execFile)("aws", [
    "cognito-idp", "admin-initiate-auth", "--region", region, "--output", "json",
    "--user-pool-id", poolId, "--client-id", webClientId,
    "--auth-flow", "ADMIN_USER_PASSWORD_AUTH",
    "--auth-parameters", JSON.stringify({ USERNAME: USER, PASSWORD: password })
  ]).catch(() => {
    // The original error is dropped because it contains the password.
    throw new Error("Sign-in through the web client failed");
  });
  return decodeJwt(JSON.parse(stdout).AuthenticationResult.AccessToken);
}

let current = 0;
let pending;

function authorizeUrl() {
  const { resource, pkce = true } = cases[current];
  const verifier = randomBytes(32).toString("base64url");
  pending = { state: randomBytes(16).toString("hex"), verifier };
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    state: pending.state,
    scope: `${resource ?? LOCAL}/entries.read`
  });
  if (resource) params.set("resource", resource);
  if (pkce) {
    params.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
    params.set("code_challenge_method", "S256");
  }
  return `${domain}/oauth2/authorize?${params}`;
}

async function handleCallback(url) {
  const { name, finish } = cases[current];
  const code = url.searchParams.get("code");
  if (!code) {
    check(name, false, `${url.searchParams.get("error")}: ${url.searchParams.get("error_description")}`);
    return;
  }
  const { verifier } = pending;
  try {
    await finish((overrides) => {
      const params = {
        grant_type: "authorization_code",
        code,
        redirect_uri: CALLBACK,
        code_verifier: verifier,
        ...overrides
      };
      if (!params.code_verifier) delete params.code_verifier;
      return requestToken(params);
    });
  } catch (error) {
    check(name, false, error.message);
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, CALLBACK);
  const redirect = () => res.writeHead(302, { Location: authorizeUrl() }).end();

  if (url.pathname === "/" && current < cases.length) return redirect();
  if (url.pathname !== "/callback" || !pending || url.searchParams.get("state") !== pending.state) {
    return res.writeHead(404).end();
  }

  await handleCallback(url);
  pending = undefined;
  current++;
  if (current < cases.length) return redirect();

  res.end("All checks finished. You can close this tab.");
  await finishUp();
});

async function finishUp() {
  try {
    const web = await webClient;
    check("Web client: same user has the same sub", web.sub === userSub);
    check("Web client: different client_id", web.client_id === webClientId);
    note("Web client: aud and scope", `aud=${web.aud}, scope=${web.scope}`);
  } catch (error) {
    check("Web client", false, error.message);
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
  process.exit(failures ? 1 : 0);
}

const webClient = checkWebClient();
webClient.catch(() => {}); // Reported in finishUp.

server.listen(8765, "localhost", () => console.log("Open http://localhost:8765 and sign in."));
setTimeout(() => {
  console.log("Stopped: nobody finished signing in within 30 minutes.");
  process.exit(1);
}, WAIT_FOR_SIGN_IN_MS);
