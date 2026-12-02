import { describe, expect, it } from "vitest";
import { barFor, buildTimeline, phaseOf, projectInputProblem } from "./rules";

describe("phaseOf", () => {
  const base = { status: "active" as const, startDate: "2026-10-01", endDate: "2026-12-30", budgetUsed: 0.5 };
  it("names where a project stands", () => {
    expect(phaseOf({ ...base, status: "closed" }, "2026-12-02").label).toBe("Closed");
    expect(phaseOf({ ...base, startDate: "2027-01-01" }, "2026-12-02").label).toBe("Not started");
    expect(phaseOf({ ...base, budgetUsed: 1.02 }, "2026-12-02").label).toBe("Over budget");
    expect(phaseOf({ ...base, endDate: "2026-11-30" }, "2026-12-02").label).toBe("Past end date");
    expect(phaseOf({ ...base, budgetUsed: 0.88 }, "2026-12-02").label).toBe("Near budget");
    expect(phaseOf(base, "2026-12-02").label).toBe("In progress");
    expect(phaseOf({ ...base, budgetUsed: null, endDate: null }, "2026-12-02").label).toBe("In progress");
  });
  it("puts a budget overrun before an overdue end date", () => {
    expect(phaseOf({ ...base, endDate: "2026-11-30", budgetUsed: 1.1 }, "2026-12-02").key).toBe("over_budget");
  });
});

describe("the timeline", () => {
  const today = "2026-12-02";
  it("spans whole months and puts today and each bar in proportion", () => {
    const t = buildTimeline([{ startDate: "2026-10-10", endDate: "2027-01-20" }], today, "AD");
    expect(t.from).toBe("2026-10-01");
    expect(t.to).toBe("2027-01-31");
    expect(t.days).toBe(123);
    expect(t.months.map((m) => m.key)).toEqual(["2026-10", "2026-11", "2026-12", "2027-01"]);
    expect(t.months.reduce((s, m) => s + m.widthPct, 0)).toBeCloseTo(100, 6);
    expect(t.months[1].leftPct).toBeCloseTo((31 / 123) * 100, 6);
    expect(t.todayPct).toBeCloseTo((62 / 123) * 100, 6);
    const bar = barFor({ startDate: "2026-10-10", endDate: "2027-01-20" }, t);
    expect(bar.leftPct).toBeCloseTo((9 / 123) * 100, 6);
    expect(bar.widthPct).toBeCloseTo((103 / 123) * 100, 6);
    expect(bar.openEnded).toBe(false);
  });

  it("gives a project with no end date room to run", () => {
    const t = buildTimeline([{ startDate: "2026-11-05", endDate: null }], today, "AD");
    expect(t.to >= "2027-01-16").toBe(true);
    const bar = barFor({ startDate: "2026-11-05", endDate: null }, t);
    expect(bar.openEnded).toBe(true);
    expect(bar.leftPct + bar.widthPct).toBeCloseTo(100, 6);
  });

  it("always includes today, even with no projects, and months follow the Nepali calendar", () => {
    const t = buildTimeline([], today, "BS");
    expect(t.todayPct).toBeGreaterThan(0);
    expect(t.todayPct).toBeLessThan(100);
    expect(t.months.length).toBeGreaterThanOrEqual(2);
    expect(t.months.reduce((s, m) => s + m.widthPct, 0)).toBeCloseTo(100, 6);
  });
});

describe("projectInputProblem", () => {
  const ok = { name: "Kapan Road", startDate: "2026-10-17", endDate: "2026-12-30", contractValue: 1200000, budgets: [{ accountId: "a", amount: 100 }] };
  it("accepts a good form", () => {
    expect(projectInputProblem(ok)).toBeNull();
    expect(projectInputProblem({ ...ok, endDate: null, contractValue: null, budgets: [] })).toBeNull();
  });
  it("says what is wrong", () => {
    expect(projectInputProblem({ ...ok, name: "  " })).toMatch(/name/);
    expect(projectInputProblem({ ...ok, startDate: "" })).toMatch(/starts/);
    expect(projectInputProblem({ ...ok, endDate: "2026-10-01" })).toMatch(/before the start/);
    expect(projectInputProblem({ ...ok, contractValue: -1 })).toMatch(/negative/);
    expect(projectInputProblem({ ...ok, budgets: [{ accountId: "a", amount: 0 }] })).toMatch(/above zero/);
    expect(projectInputProblem({ ...ok, budgets: [{ accountId: "a", amount: 5 }, { accountId: "a", amount: 6 }] })).toMatch(/once/);
    expect(projectInputProblem({ ...ok, budgets: [{ accountId: "", amount: 5 }] })).toMatch(/Choose an account/);
  });
});
