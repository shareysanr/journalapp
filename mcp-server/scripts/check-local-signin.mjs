// Signs in to the local MCP server the way Claude does, as both test users, and
// checks that each sees only their own entries. It knows only the server's address
// and the client ID, and discovers the rest. See DEV_COGNITO.md for the setup.
//
//   node --env-file=.env.cognito-dev scripts/check-local-signin.mjs
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const MCP_URL = "http://127.0.0.1:3001/mcp";
const CALLBACK = "http://localhost:8765/callback";
const CLIENT_ID = process.env.COGNITO_MCP_CLIENT_ID;
const WAIT_FOR_SIGN_IN_MS = 30 * 60 * 1000;
const users = [
  { email: "mcp-user-a@example.com", dates: ["2026-12-04", "2026-12-02", "2026-12-01"] },
  { email: "mcp-user-b@example.com", dates: ["2026-12-03"] }
];

let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`);
}

const callTool = (token) =>
  fetch(MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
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

async function discover() {
  const refused = await callTool();
  check("No token is refused", refused.status === 401, String(refused.status));
  const challenge = refused.headers.get("WWW-Authenticate") ?? "";
  const field = (name) => new RegExp(`${name}="([^"]+)"`).exec(challenge)?.[1];

  const resource = await (await fetch(field("resource_metadata"))).json();
  check("Resource metadata names this server", resource.resource === MCP_URL, resource.resource);

  // The addresses that MCP clients try, in order.
  const issuer = new URL(resource.authorization_servers[0]);
  const candidates = [
    `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`,
    `${issuer.origin}/.well-known/openid-configuration${issuer.pathname}`,
    `${issuer.href}/.well-known/openid-configuration`
  ];
  let metadata;
  for (const url of candidates) {
    const response = await fetch(url);
    if (response.ok) {
      metadata = await response.json();
      break;
    }
  }
  check("Cognito metadata has the same issuer", metadata?.issuer === issuer.href);
  check("Cognito advertises PKCE", metadata?.code_challenge_methods_supported?.includes("S256"));
  return { metadata, scope: field("scope"), resource: resource.resource };
}

const { metadata, scope, resource } = await discover();
let current = 0;
let pending;

function authorizeUrl() {
  const verifier = randomBytes(32).toString("base64url");
  pending = { state: randomBytes(16).toString("hex"), verifier };
  const url = new URL(metadata.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: CALLBACK,
    state: pending.state,
    scope,
    resource,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    // Not sent by Claude: asks again, so that the second user can sign in.
    prompt: "login",
    login_hint: users[current].email
  }).toString();
  return url.href;
}

async function checkUser(url) {
  const { email, dates } = users[current];
  const code = url.searchParams.get("code");
  if (!code) {
    return check(`${email}: sign-in`, false, url.searchParams.get("error_description") ?? "no code");
  }
  const response = await fetch(metadata.token_endpoint, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: CLIENT_ID,
      redirect_uri: CALLBACK,
      code_verifier: pending.verifier,
      resource
    })
  });
  const { access_token: token, error } = await response.json();
  if (!token) return check(`${email}: token`, false, error);

  const answer = await callTool(token);
  const text = await answer.text();
  const data = text.split("\n").find((line) => line.startsWith("data: {"));
  const { result } = JSON.parse(data ? data.slice("data: ".length) : text);
  if (result?.isError || !result) return check(`${email}: tool call`, false, text.slice(0, 300));
  const got = JSON.parse(result.content[0].text).entries.map(({ date }) => date);
  check(`${email}: sees exactly their entries`, String(got) === String(dates), got.join(", "));

  const [header, payload, signature] = token.split(".");
  const altered = `${header}.${payload}.${signature.startsWith("A") ? "B" : "A"}${signature.slice(1)}`;
  check(`${email}: altered token is refused`, (await callTool(altered)).status === 401);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, CALLBACK);
  const redirect = () => res.writeHead(302, { Location: authorizeUrl() }).end();
  if (url.pathname === "/" && current < users.length) return redirect();
  if (url.pathname !== "/callback" || !pending || url.searchParams.get("state") !== pending.state) {
    return res.writeHead(404).end();
  }

  await checkUser(url).catch((error) => check(users[current].email, false, error.message));
  pending = undefined;
  current++;
  if (current < users.length) return redirect();

  res.end("All checks finished. You can close this tab.");
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
  setTimeout(() => process.exit(failures ? 1 : 0), 200);
});

server.listen(8765, "localhost", () => console.log("Open http://localhost:8765 and sign in."));
setTimeout(() => {
  console.log("Stopped: nobody finished signing in within 30 minutes.");
  process.exit(1);
}, WAIT_FOR_SIGN_IN_MS);
