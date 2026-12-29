// DATA LAYER: gets entries from the Clarity REST API. Nothing here knows about MCP.
import * as z from "zod/v4";
import type { SignServiceToken } from "../serviceToken.js";

const TIMEOUT_MS = 10_000;
// A year of long entries is under 1 MB. The limit protects the server's memory.
export const MAX_RESPONSE_BYTES = 2_000_000;

// Same fields as the Entry type in backend/src/routes/entries.routes.ts.
const entrySchema = z.object({
  id: z.number(),
  date: z.string(), // YYYY-MM-DD
  goalsPlanned: z.string(),
  numGoals: z.number(),
  goalsCompleted: z.number(),
  distractions: z.array(z.string()),
  negativeComponents: z.array(z.string()),
  positiveComponents: z.array(z.string()),
  difficulty: z.number(), // 1-10
  rating: z.number(), // 1-10
  mood: z.number().nullable(), // 1-10
  motivation: z.number().nullable(), // 1-10
  notes: z.string()
});

const responseSchema = z.object({ data: z.object({ entries: z.array(entrySchema) }) });

export class TooMuchDataError extends Error {
  constructor() {
    super("Clarity API response is too large");
  }
}

// Stops reading at the limit. It never returns part of a response.
async function readBody(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_RESPONSE_BYTES) {
      throw new TooMuchDataError();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined; // The original error can quote journal text.
  }
}

export type JournalEntry = z.infer<typeof entrySchema>;

// Returns one user's entries between two dates, both included, newest first.
export type GetEntries = (
  userSub: string,
  startDate: string,
  endDate: string
) => Promise<JournalEntry[]>;

export function createGetEntries(apiUrl: URL, signToken: SignServiceToken): GetEntries {
  return async (userSub, startDate, endDate) => {
    const url = new URL("/api/v1/entries", apiUrl);
    url.search = new URLSearchParams({ startDate, endDate }).toString();

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${await signToken(userSub)}` },
      // Never follow a redirect with the token attached.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!response.ok) {
      throw new Error(`Clarity API responded with status ${response.status}`);
    }

    const parsed = responseSchema.safeParse(parseJson(await readBody(response)));
    if (!parsed.success) {
      // Zod's own message is not used, so that journal text cannot reach the logs.
      throw new Error("Clarity API returned an unexpected response");
    }
    return parsed.data.data.entries;
  };
}
