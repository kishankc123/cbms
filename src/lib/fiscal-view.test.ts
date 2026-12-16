import { describe, expect, it } from "vitest";
import { splitByYear, yearInsteadOfMonth, yearViewOf } from "./fiscal-view";

const y8283 = yearViewOf({ suggested: true, code: "2082/83", startDate: "2025-07-17", endDate: "2026-07-16" });
const rows = ["2025-07-16", "2025-07-17", "2026-07-16", "2026-07-17"].map((d) => ({ d }));

describe("the picked fiscal year on a list", () => {
  it("shows only that year, first and last day included, and counts the rest", () => {
    const r = splitByYear(rows, (x) => x.d, y8283);
    expect(r.rows.map((x) => x.d)).toEqual(["2025-07-17", "2026-07-16"]);
    expect(r.hidden).toBe(2);
  });
  it("leaves nothing out for All Fiscal Years", () => {
    const all = yearViewOf({ allTime: true });
    expect(all).toBeNull();
    expect(splitByYear(rows, (x) => x.d, all)).toEqual({ rows, hidden: 0 });
  });
  it("opens a monthly screen on the picked year only when today is outside it", () => {
    expect(yearInsteadOfMonth(y8283, "2026-07-16")).toBeNull();
    expect(yearInsteadOfMonth(y8283, "2026-07-17")).toBe(y8283);
    expect(yearInsteadOfMonth(null, "2026-07-17")).toBeNull();
  });
});
