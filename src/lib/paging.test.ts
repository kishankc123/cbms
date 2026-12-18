import { describe, expect, it } from "vitest";
import { monthTotals, shortAmount } from "./month-totals";
import { pageNumbers, pageSizeOf } from "./paging";
import { changeInvoiceQuery, invoiceListParams, parseInvoiceListQuery } from "./sales/invoice-list-query";

describe("paging", () => {
  it("shows the first, last and nearby pages", () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(1, 10)).toEqual([1, 2, "gap", 10]);
    expect(pageNumbers(5, 10)).toEqual([1, "gap", 4, 5, 6, "gap", 10]);
    expect(pageNumbers(4, 10)).toEqual([1, 2, 3, 4, 5, "gap", 10]);
    expect(pageNumbers(10, 10)).toEqual([1, "gap", 9, 10]);
  });
  it("takes only a size on offer", () => {
    expect(pageSizeOf("100", "25")).toBe(100);
    expect(pageSizeOf("5000", "25")).toBe(25);
    expect(pageSizeOf(undefined, undefined)).toBe(50);
  });
});

describe("months of a list", () => {
  const days = [{ date: "2026-11-16", count: 2, total: 100 }, { date: "2026-11-17", count: 1, total: 50 }, { date: "2026-12-01", count: 1, total: 25 }];
  it("follows the organization's calendar, newest first", () => {
    expect(monthTotals(days, "BS", false).map((m) => [m.label, m.count, m.total])).toEqual([["Mangsir", 2, 75], ["Kartik", 2, 100]]);
    expect(monthTotals(days, "AD", true).map((m) => [m.key, m.label, m.count, m.total])).toEqual([["2026-12-01", "December 2026", 1, 25], ["2026-11-01", "November 2026", 3, 150]]);
  });
  it("shortens large figures", () => {
    expect([999, 99_999.6, 1_764_300, 78_206_721].map(shortAmount)).toEqual(["999", "100,000", "17.6 lakh", "7.8 crore"]);
  });
});

describe("the invoice list's address", () => {
  const blank = parseInvoiceListQuery({});
  it("leaves out what makes no sense", () => {
    expect(parseInvoiceListQuery({ month: "junk", customer: "1; drop", status: "nope", sort: "x", page: "-3", size: "7", from: "2026-13-01" })).toEqual(blank);
  });
  it("reads back what it writes", () => {
    const q = { ...blank, month: "2026-11-17", search: "Dj & co", state: "unpaid" as const, sort: "total" as const, dir: "desc" as const, page: 3, size: 100 };
    expect(parseInvoiceListQuery(Object.fromEntries(invoiceListParams(q)))).toEqual(q);
  });
  it("goes back to page 1 on any change but the page, and keeps months, dates and a new search from fighting", () => {
    const q = { ...blank, month: "2026-11-17", page: 4 };
    expect(changeInvoiceQuery(q, { page: 5 })).toMatchObject({ page: 5, month: "2026-11-17" });
    expect(changeInvoiceQuery(q, { size: 100 })).toMatchObject({ page: 1, month: "2026-11-17" });
    expect(changeInvoiceQuery(q, { search: "neer" })).toMatchObject({ page: 1, month: "" });
    expect(changeInvoiceQuery({ ...q, search: "nee" }, { search: "neer" })).toMatchObject({ month: "2026-11-17" });
    expect(changeInvoiceQuery(q, { from: "2026-11-20" })).toMatchObject({ month: "", from: "2026-11-20" });
    expect(changeInvoiceQuery({ ...blank, from: "2026-11-20" }, { month: "2026-11-17" })).toMatchObject({ from: "", month: "2026-11-17" });
  });
});
