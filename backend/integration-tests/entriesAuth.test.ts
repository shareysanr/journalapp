import type { AddressInfo } from "net";
import type { Server } from "http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accessTokenVerifier } from "../src/config/cognito";
import { prisma } from "../src/config/prisma";
import authRoutes from "../src/routes/auth.routes";
import entriesRoutes from "../src/routes/entries.routes";
import { createTestKeyPair, signTestMcpToken } from "../tests/signTestMcpToken";
import { assertLocalTestDatabase } from "./testDatabase";

const { privateKey, publicKeyBase64 } = createTestKeyPair();
const mcpToken = (sub: string) => signTestMcpToken(privateKey, { sub });

const entry = {
  goalsPlanned: "Write tests",
  numGoals: 2,
  goalsCompleted: 1,
  distractions: ["phone"],
  negativeComponents: [],
  positiveComponents: [],
  difficulty: 5,
  rating: 7,
  mood: 6,
  motivation: 6,
  notes: "private note"
};

let server: Server;
let baseUrl: string;
let entryIdA: number;

async function call(path: string, token?: string, method = "GET", body?: object) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body && JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() };
}

const dates = (body: { data: { entries: { date: string }[] } }) =>
  body.data.entries.map(({ date }) => date);

beforeAll(async () => {
  assertLocalTestDatabase(process.env.DATABASE_URL);
  process.env.MCP_TOKEN_PUBLIC_KEY = publicKeyBase64;

  // Stands in for Cognito: "cognito:user-a" is a valid access token for user-a.
  vi.spyOn(accessTokenVerifier, "verify").mockImplementation((async (token: string) => {
    if (!token.startsWith("cognito:")) {
      throw new Error("Invalid token");
    }
    return { sub: token.slice("cognito:".length), username: "test", client_id: "test-client" };
  }) as never);

  const app = express().use(express.json()).use(authRoutes).use(entriesRoutes);
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
  assertLocalTestDatabase(process.env.DATABASE_URL);
  await prisma.user.deleteMany();
  const userA = await prisma.user.create({ data: { cognitoSub: "user-a" } });
  const userB = await prisma.user.create({ data: { cognitoSub: "user-b" } });
  const add = (userId: number, date: string) =>
    prisma.entry.create({ data: { ...entry, userId, date: new Date(date) } });
  entryIdA = (await add(userA.id, "2026-12-01")).id;
  await add(userA.id, "2026-12-04");
  await add(userA.id, "2026-12-07");
  await add(userB.id, "2026-12-05");
});

afterAll(async () => {
  server?.close();
  await prisma.$disconnect();
});

describe("frontend (Cognito) access is unchanged", () => {
  it("lists all of the user's entries in the same response shape", async () => {
    const { status, body } = await call("/api/v1/entries", "cognito:user-a");
    expect(status).toBe(200);
    expect(Object.keys(body.data).sort()).toEqual(["endDate", "entries", "startDate"]);
    expect(dates(body)).toEqual(["2026-12-07", "2026-12-04", "2026-12-01"]);
    expect(body.data.entries[2]).toEqual({ id: entryIdA, date: "2026-12-01", ...entry });
  });

  it("can still create, read, update and delete", async () => {
    const token = "cognito:user-a";
    const created = await call("/api/v1/entries", token, "POST", entry);
    expect(created.status).toBe(201);
    const path = `/api/v1/entries/${created.body.data.id}`;
    expect((await call(path, token)).status).toBe(200);
    expect((await call(path, token, "PUT", { ...entry, rating: 9 })).body.data.rating).toBe(9);
    expect((await call(path, token, "DELETE")).status).toBe(200);
  });

  it("creates the user on first use", async () => {
    expect((await call("/api/v1/entries", "cognito:new-user")).body.data.entries).toEqual([]);
    expect(await prisma.user.count({ where: { cognitoSub: "new-user" } })).toBe(1);
  });

  it("returns the same 401 without a valid token", async () => {
    const unauthorized = { status: 401, body: { error: { message: "Unauthorized" } } };
    expect(await call("/api/v1/entries")).toEqual(unauthorized);
    expect(await call("/api/v1/entries", "wrong")).toEqual(unauthorized);
  });
});

describe("MCP access", () => {
  it("reads only the entries of the user in the token", async () => {
    expect(dates((await call("/api/v1/entries", mcpToken("user-a"))).body)).toHaveLength(3);
    expect(dates((await call("/api/v1/entries", mcpToken("user-b"))).body)).toEqual(["2026-12-05"]);
  });

  it("filters by date, including both ends", async () => {
    const get = async (query: string) =>
      dates((await call(`/api/v1/entries?${query}`, mcpToken("user-a"))).body);
    expect(await get("startDate=2026-12-01&endDate=2026-12-04")).toEqual([
      "2026-12-04",
      "2026-12-01"
    ]);
    expect(await get("startDate=2026-12-04")).toEqual(["2026-12-07", "2026-12-04"]);
    expect(await get("endDate=2026-12-01")).toEqual(["2026-12-01"]);
    expect((await call("/api/v1/entries?startDate=bad", mcpToken("user-a"))).status).toBe(400);
    // PostgreSQL accepts year 1 but has no year 0.
    expect((await call("/api/v1/entries?startDate=0001-01-01", mcpToken("user-a"))).status).toBe(200);
    expect((await call("/api/v1/entries?startDate=0000-12-31", mcpToken("user-a"))).status).toBe(400);
  });

  it("is refused on every other route", async () => {
    const token = mcpToken("user-a");
    const path = `/api/v1/entries/${entryIdA}`;
    expect((await call("/api/v1/entries", token, "POST", entry)).status).toBe(401);
    expect((await call(path, token)).status).toBe(401);
    expect((await call(path, token, "PUT", entry)).status).toBe(401);
    expect((await call(path, token, "DELETE")).status).toBe(401);
    expect((await call("/api/v1/me", token)).status).toBe(401);
    expect(await prisma.entry.count()).toBe(4);
  });

  it("rejects tokens signed with another key and does not create a user", async () => {
    const forged = signTestMcpToken(createTestKeyPair().privateKey, { sub: "intruder" });
    expect((await call("/api/v1/entries", forged)).status).toBe(401);
    expect(await prisma.user.count({ where: { cognitoSub: "intruder" } })).toBe(0);
  });
});

describe("without MCP_TOKEN_PUBLIC_KEY", () => {
  it("rejects MCP tokens while Cognito tokens still work", async () => {
    vi.resetModules();
    vi.stubEnv("MCP_TOKEN_PUBLIC_KEY", "");
    const { requireAuthOrMcp } = await import("../src/middleware/requireAuthOrMcp");
    const status = vi.fn().mockReturnValue({ json: vi.fn() });
    const next = vi.fn();
    await requireAuthOrMcp(
      { headers: { authorization: `Bearer ${mcpToken("user-a")}` }, path: "/" } as never,
      { status } as never,
      next
    );
    expect(status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    expect((await call("/api/v1/entries", "cognito:user-a")).status).toBe(200);
  });
});
