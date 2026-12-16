import { describe, expect, it } from "vitest";
import { ledgerRange } from "./ledger-range";

const none = { from: null, to: null };
const year = { from: "2026-07-17", to: "2027-07-16" };
const today = "2026-12-16";

describe("the dates a ledger opens on", () => {
  it("are this month so far, in the organization's calendar", () => {
    expect(ledgerRange(none, year, year, "AD", today)).toEqual({ from: "2026-12-01", to: today });
    expect(ledgerRange(none, year, year, "BS", today)).toEqual({ from: "2026-12-16", to: today }); // 1 Poush 2083
    expect(ledgerRange(none, null, { from: "1943-04-14", to: today }, "AD", today)).toEqual({ from: "2026-12-01", to: today }); // All Time
  });
  it("are the last month of a year that is over, and the first of one not begun", () => {
    const last = { from: "2025-07-17", to: "2026-07-16" };
    expect(ledgerRange(none, last, last, "AD", today)).toEqual({ from: "2026-07-01", to: "2026-07-16" });
    const next = { from: "2027-07-17", to: "2028-07-15" };
    expect(ledgerRange(none, next, next, "AD", today)).toEqual({ from: "2027-07-17", to: "2027-07-31" });
  });
  it("are the ones in the link when it has any", () => {
    expect(ledgerRange({ from: "2026-08-01", to: "2026-09-30" }, year, year, "AD", today)).toEqual({ from: "2026-08-01", to: "2026-09-30" });
    expect(ledgerRange({ from: null, to: "2026-09-30" }, year, year, "AD", today)).toEqual({ from: year.from, to: "2026-09-30" });
    expect(ledgerRange({ from: "2026-10-01", to: "2026-09-30" }, year, year, "AD", today)).toEqual({ from: "2026-09-30", to: "2026-09-30" });
  });
});
