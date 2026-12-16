import { describe, expect, it } from "vitest";
import { closingBlockers, yearsNotAdded } from "./fiscal-year-rules";

const y82 = { code: "2082/83", startDate: "2025-07-17", endDate: "2026-07-16", status: "open" };
const y83 = { code: "2083/84", startDate: "2026-07-17", endDate: "2027-07-16", status: "open" };

describe("closing a fiscal year", () => {
  it("waits until the day after the year ends", () => {
    expect(closingBlockers(y82, [y82, y83], "2026-07-16", "AD")).toHaveLength(1);
    expect(closingBlockers(y82, [y82, y83], "2026-07-17", "AD")).toEqual([]);
  });
  it("needs every earlier year closed, a reopened one included", () => {
    expect(closingBlockers(y83, [y83, y82], "2027-08-01", "AD")).toEqual(["Close the earlier fiscal year first: 2082/83."]);
    expect(closingBlockers(y83, [y83, { ...y82, status: "reopened" }], "2027-08-01", "AD")).toHaveLength(1);
    expect(closingBlockers(y83, [y83, { ...y82, status: "closed" }], "2027-08-01", "AD")).toEqual([]);
  });
});

describe("dates in a year that was not added", () => {
  it("names the year, once, with its first date", () => {
    expect(yearsNotAdded(["2026-07-17", "2027-07-17", "2027-08-01", ""], [y83], "2026-12-16")).toEqual([{ code: "2084/85", firstDate: "2027-07-17" }]);
    expect(yearsNotAdded(["2026-07-16"], [y83], "2026-12-16")).toEqual([{ code: "2082/83", firstDate: "2026-07-16" }]);
  });
  it("leaves the current year alone when no year has been added at all", () => {
    expect(yearsNotAdded(["2026-12-16"], [], "2026-12-16")).toEqual([]);
    expect(yearsNotAdded(["2028-01-01"], [], "2026-12-16")).toHaveLength(1);
  });
});
