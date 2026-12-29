import { describe, expect, it } from "vitest";
import { parseEntryDateRange } from "../src/utils/entryDateRange";

describe("parseEntryDateRange", () => {
  it("accepts no dates, one date, or both", () => {
    expect(parseEntryDateRange({})).toEqual({ ok: true, data: {} });
    expect(parseEntryDateRange({ startDate: "2026-12-01" }).ok).toBe(true);
    expect(parseEntryDateRange({ endDate: "2026-12-01" }).ok).toBe(true);
    expect(parseEntryDateRange({ startDate: "2026-12-01", endDate: "2026-12-01" })).toEqual({
      ok: true,
      data: { startDate: "2026-12-01", endDate: "2026-12-01" }
    });
  });

  it.each(["", "12/01/2026", "2026-2-1", "2026-02-30", "2026-13-01", "0000-01-01", ["2026-12-01", "2026-12-02"]])(
    "rejects %j",
    (value) => {
      expect(parseEntryDateRange({ startDate: value }).ok).toBe(false);
      expect(parseEntryDateRange({ endDate: value }).ok).toBe(false);
    }
  );

  it("rejects a reversed range", () => {
    expect(parseEntryDateRange({ startDate: "2026-12-07", endDate: "2026-12-01" })).toEqual({
      ok: false,
      message: "startDate must be on or before endDate"
    });
  });
});
