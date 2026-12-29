// TOOL LAYER: what the model can call. Nothing here knows about HTTP.
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { TooMuchDataError, type GetEntries } from "../data/journalEntries.js";

const MAX_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;

// One schema, two uses: the SDK converts it to JSON Schema for tools/list, and
// checks every tools/call against it before the handler runs.
// The describe() texts are the only documentation the model gets for each field.
// There is no user field on purpose: the model must not choose whose journal to read.
const inputSchema = z
  .object({
    startDate: z.iso.date().describe("First date to include, as YYYY-MM-DD"),
    endDate: z.iso
      .date()
      .describe(
        "Last date to include, as YYYY-MM-DD. Must be on or after startDate, " +
          `and the range can cover at most ${MAX_DAYS} days`
      )
  })
  // JSON Schema cannot express these rules, so describe() above states the main ones.
  .refine(({ startDate }) => !startDate.startsWith("0000"), {
    message: "startDate must be in year 0001 or later"
  })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "startDate must be on or before endDate"
  })
  .refine(
    ({ startDate, endDate }) => (Date.parse(endDate) - Date.parse(startDate)) / DAY_MS < MAX_DAYS,
    { message: `The range can cover at most ${MAX_DAYS} days` }
  );

function errorResult(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

export function registerGetJournalEntries(server: McpServer, getEntries: GetEntries): void {
  server.registerTool(
    "get_journal_entries",
    {
      title: "Get journal entries",
      // The model reads this to decide when to use the tool.
      description:
        "Get the signed-in user's Clarity productivity journal entries between two dates " +
        "(both included), newest first. " +
        "Each entry has planned and completed goals, distractions, positive and negative factors, " +
        "notes, and 1-10 scores for difficulty, rating, mood and motivation. " +
        "Days without an entry are not listed.",
      inputSchema,
      // A hint for clients, not a restriction the SDK enforces.
      annotations: { readOnlyHint: true }
    },
    async ({ startDate, endDate }, ctx) => {
      // Set by the authenticate middleware (see app.ts), never by the model.
      const userSub = ctx.http?.authInfo?.extra?.sub;
      if (typeof userSub !== "string" || userSub === "") {
        return errorResult("Not signed in to Clarity.");
      }

      try {
        const entries = await getEntries(userSub, startDate, endDate);
        const result = { startDate, endDate, count: entries.length, entries };

        // A tool result is a list of content blocks. The model reads this text.
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        // Details go to the server's log. The model gets a general message.
        console.error("get_journal_entries failed:", error instanceof Error ? error.message : error);
        if (error instanceof TooMuchDataError) {
          return errorResult(
            "There is too much journal data between these dates to return at once, " +
              "so no entries were returned. Try a shorter date range."
          );
        }
        return errorResult("Could not get journal entries from Clarity. Try again later.");
      }
    }
  );
}
