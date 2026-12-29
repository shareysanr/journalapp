import { dateStringToUtcStart } from "./reportSchedule";

export type EntryDateRange = { startDate?: string; endDate?: string };

export type ParseEntryDateRangeResult =
  | { ok: true; data: EntryDateRange }
  | { ok: false; message: string };

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  // PostgreSQL has no year 0.
  if (value.startsWith("0000")) {
    return false;
  }
  // Rejects dates such as 2026-02-30, which JavaScript would roll into March.
  const date = dateStringToUtcStart(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

// Both dates are optional and inclusive.
export function parseEntryDateRange(query: Record<string, unknown>): ParseEntryDateRangeResult {
  const { startDate, endDate } = query;

  if (startDate !== undefined && !isCalendarDate(startDate)) {
    return { ok: false, message: "startDate must be a valid date (YYYY-MM-DD)" };
  }
  if (endDate !== undefined && !isCalendarDate(endDate)) {
    return { ok: false, message: "endDate must be a valid date (YYYY-MM-DD)" };
  }
  if (startDate !== undefined && endDate !== undefined && startDate > endDate) {
    return { ok: false, message: "startDate must be on or before endDate" };
  }

  return { ok: true, data: { startDate, endDate } };
}
