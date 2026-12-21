import { describe, expect, it } from "vitest";
import { compareLines, lineMatchesSearch, pageOf, reconcileSizeOf, reconcileSortOf, type ReconcileSort } from "./reconcile-list";

const rows = [
  { id: "a", transactionDate: "2026-01-02", amount: -50 },
  { id: "b", transactionDate: "2026-01-03", amount: 8 },
  { id: "c", transactionDate: "2026-01-01", amount: 100 },
  { id: "d", transactionDate: "2026-01-03", amount: -8 },
];
const order = (s: ReconcileSort) =>
  [...rows]
    .sort(compareLines(s))
    .map((r) => r.id)
    .join("");

describe("the bank reconciliation list", () => {
  it("sorts by date, or by size whichever way the money went", () => {
    expect(order("newest")).toBe("bdac");
    expect(order("oldest")).toBe("cabd");
    expect(order("largest")).toBe("cabd");
    expect(order("smallest")).toBe("bdac");
  });
  it("finds a line by its words, its note or its amount", () => {
    const l = { description: "Payment to Gyan", reference: "FT-9", flagNote: "Ask bank", amount: -10000 };
    for (const q of ["", "gyan", "ft-9", "ask", "10,000", "10000.00", "-10000"]) expect(lineMatchesSearch(l, q)).toBe(true);
    for (const q of ["ram", "10,001", ",", "."]) expect(lineMatchesSearch(l, q)).toBe(false);
  });
  it("goes back to the last page when the page asked for has emptied", () => {
    expect(pageOf([1, 2, 3], 2, 2)).toEqual({ rows: [3], page: 2 });
    expect(pageOf([1, 2], 2, 2)).toEqual({ rows: [1, 2], page: 1 });
    expect(pageOf([], 4, 2)).toEqual({ rows: [], page: 1 });
    expect(pageOf([1], NaN, 2).page).toBe(1);
  });
  it("falls back to the usual order and size for anything else", () => {
    expect([reconcileSortOf("largest"), reconcileSortOf("x"), reconcileSizeOf("200"), reconcileSizeOf(9999)]).toEqual(["largest", "newest", 200, 50]);
  });
});
