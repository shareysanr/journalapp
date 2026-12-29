// Sends real MCP requests to the app, with a stub in place of the Clarity API.
import { generateKeyPairSync } from "node:crypto";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { RequestHandler } from "express";
import { jwtVerify } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createGetEntries, MAX_RESPONSE_BYTES } from "../src/data/journalEntries.js";
import { createServiceTokenSigner } from "../src/serviceToken.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");

const entry = {
  id: 1,
  date: "2026-12-01",
  goalsPlanned: "Write tests",
  numGoals: 2,
  goalsCompleted: 1,
  distractions: ["phone"],
  negativeComponents: [],
  positiveComponents: [],
  difficulty: 5,
  rating: 7,
  mood: null,
  motivation: null,
  notes: "private note"
};

let apiRequests: { url: string; authorization: string }[];
let respond: RequestListener;
let api: Server;
let mcp: Server;

// Test login: the x-test-user header says who is signed in.
const authenticate: RequestHandler = (req, _res, next) => {
  const sub = req.headers["x-test-user"];
  if (sub) {
    req.auth = { token: "t", clientId: "test", scopes: [], extra: { sub } };
  }
  next();
};

const listen = (server: Server) =>
  new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });

const json =
  (status: number, body: unknown): RequestListener =>
  (_req, res) => {
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  };

function post(body: string, user?: string) {
  const { port } = mcp.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(user ? { "x-test-user": user } : {})
    },
    body
  });
}

async function rpc(method: string, params: object, user?: string) {
  const response = await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), user);
  const text = await response.text();
  // The answer is either plain JSON or a one-message event stream.
  const data = text.split("\n").find((line) => line.startsWith("data: {"));
  return JSON.parse(data ? data.slice("data: ".length) : text).result;
}

const callTool = (args: object, user?: string) =>
  rpc("tools/call", { name: "get_journal_entries", arguments: args }, user);

const week = { startDate: "2026-12-01", endDate: "2026-12-07" };

beforeAll(async () => {
  api = createServer((req, res) => {
    apiRequests.push({ url: req.url!, authorization: req.headers.authorization ?? "" });
    respond(req, res);
  });
  const apiUrl = new URL(`http://127.0.0.1:${await listen(api)}`);
  const getEntries = createGetEntries(apiUrl, createServiceTokenSigner(privateKey));
  mcp = createServer(createApp({ host: "127.0.0.1", authenticate, getEntries }));
  await listen(mcp);
});

beforeEach(() => {
  apiRequests = [];
  respond = json(200, { data: { entries: [entry], startDate: "x", endDate: "y" } });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterAll(() => {
  api.close();
  mcp.close();
});

describe("get_journal_entries", () => {
  it("does not let the model choose a user", async () => {
    const { tools } = await rpc("tools/list", {});
    expect(Object.keys(tools[0].inputSchema.properties)).toEqual(["startDate", "endDate"]);

    await callTool({ ...week, sub: "user-b", userId: 2 }, "user-a");
    const token = apiRequests[0].authorization.replace("Bearer ", "");
    expect((await jwtVerify(token, publicKey)).payload.sub).toBe("user-a");
  });

  it("returns the API's entries for the requested dates", async () => {
    const result = await callTool(week, "user-a");
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text)).toEqual({ ...week, count: 1, entries: [entry] });
    expect(apiRequests[0].url).toBe(
      "/api/v1/entries?startDate=2026-12-01&endDate=2026-12-07"
    );
  });

  it("returns a full year of long entries complete", async () => {
    const entries = Array.from({ length: 366 }, (_, id) => ({
      ...entry,
      id,
      notes: `${id} ${"é".repeat(1000)}`
    }));
    respond = json(200, { data: { entries } });
    const result = await callTool({ startDate: "2026-01-01", endDate: "2026-12-31" }, "user-a");
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text).entries).toEqual(entries);
  });

  it("returns an error, not partial entries, when there is too much data", async () => {
    const body = JSON.stringify({ data: { entries: [entry] } });
    respond = (_req, res) => void res.end(body.padEnd(MAX_RESPONSE_BYTES));
    expect((await callTool(week, "user-a")).isError).toBeFalsy();

    respond = (_req, res) => void res.end(body.padEnd(MAX_RESPONSE_BYTES + 1));
    const result = await callTool(week, "user-a");
    expect(result.isError).toBe(true);
    expect(result.content).toHaveLength(1);
    expect(result.content[0].text).toContain("Try a shorter date range");
    expect(result.content[0].text).not.toContain("private note");
  });

  it("refuses batches without calling the API", async () => {
    const call = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_journal_entries", arguments: week }
    };
    const response = await post(JSON.stringify([call, { ...call, id: 2 }]), "user-a");
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toContain("one message per request");
    expect(apiRequests).toEqual([]);
  });

  it("does not log or return the content of malformed requests", async () => {
    const response = await post('{"a": secret-detail}');
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("secret-detail");
    expect(console.error).toHaveBeenLastCalledWith("Request failed:", 400, "entity.parse.failed");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret-detail");
  });

  it("signs a 60-second read-only token for the signed-in user", async () => {
    await callTool(week, "user-a");
    const token = apiRequests[0].authorization.replace("Bearer ", "");
    const { payload, protectedHeader } = await jwtVerify(token, publicKey);
    expect(protectedHeader).toEqual({ alg: "EdDSA", kid: "clarity-mcp-1" });
    expect(payload).toEqual({
      iss: "https://clarity-mcp.internal",
      aud: "clarity-api",
      sub: "user-a",
      scope: "entries:read",
      iat: expect.any(Number),
      exp: payload.iat! + 60
    });
  });

  it("does not call the API when nobody is signed in", async () => {
    expect((await callTool(week)).isError).toBe(true);
    expect(apiRequests).toEqual([]);
  });

  it.each([
    ["reversed", { startDate: "2026-12-07", endDate: "2026-12-01" }],
    ["year 0000", { startDate: "0000-01-01", endDate: "0000-01-02" }],
    ["impossible", { startDate: "2026-02-30", endDate: "2026-03-01" }],
    ["too long", { startDate: "2025-01-01", endDate: "2026-01-02" }]
  ])("rejects %s date ranges before calling the API", async (_name, args) => {
    expect((await callTool(args, "user-a")).isError).toBe(true);
    expect(apiRequests).toEqual([]);
  });

  it.each<[string, RequestListener]>([
    ["an error status", json(500, { error: { message: "secret detail" } })],
    ["an unexpected body", json(200, { data: { entries: [{ notes: "secret detail" }] } })],
    ["malformed JSON", (_req, res) => void res.end('secret detail')],
    ["a redirect", (_req, res) => void res.writeHead(302, { Location: "/elsewhere" }).end()]
  ])("reports %s without exposing details", async (_name, listener) => {
    respond = listener;
    const result = await callTool(week, "user-a");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).not.toContain("secret detail");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret detail");
    expect(apiRequests).toHaveLength(1);
  });
});
