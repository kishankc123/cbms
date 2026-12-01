import { describe, expect, it } from "vitest";
import { addUp, amountIn, attributeCustomer, groupByPeriod, modeColumns, NO_MODE, OTHER_MODES, panelRows, OTHER_CREDIT, UNMATCHED, unpaidOf, type LedgerCredit, type Part, type ReportInvoice, type SettledInvoice } from "./sales-by-mode-rules";

const inv = (id: string, date: string, total: number, paid: number, own: Part[] = []): SettledInvoice => ({ id, number: id, date, total, paid, ownAllocated: own.reduce((s, p) => s + p.amount, 0), own });
const atSale = (label: string, amount: number, date: string): Part => ({ kind: "money", label, amount, date, atSale: true });
const pay = (date: string, label: string, amount: number, order = date): LedgerCredit => ({ date, order, amount, kind: "money", label });
const ret = (date: string, amount: number): LedgerCredit => ({ date, order: date, amount, kind: "returned", label: "Sales return" });
const brief = (parts: Part[] | undefined) => (parts ?? []).map((p) => [p.kind, p.label, p.amount]);

describe("attributeCustomer", () => {
  it("keeps what was taken with the invoice, split by mode", () => {
    const out = attributeCustomer([inv("A", "2026-11-01", 100, 100, [atSale("Cash", 60, "2026-11-01"), atSale("Fonepay", 40, "2026-11-01")])], [], []);
    expect(brief(out.get("A"))).toEqual([["money", "Cash", 60], ["money", "Fonepay", 40]]);
    expect(out.get("A")!.every((p) => p.atSale)).toBe(true);
  });

  it("gives later payments to the oldest invoices first, splitting a payment between them", () => {
    const out = attributeCustomer(
      [inv("B", "2026-11-05", 100, 20), inv("A", "2026-11-01", 100, 100)],
      [pay("2026-11-10", "Cash", 70), pay("2026-11-12", "Fonepay", 50)],
      []
    );
    expect(brief(out.get("A"))).toEqual([["money", "Cash", 70], ["money", "Fonepay", 30]]);
    expect(brief(out.get("B"))).toEqual([["money", "Fonepay", 20]]);
    expect(out.get("A")!.some((p) => p.atSale)).toBe(false);
  });

  it("calls money received before the invoice date an advance", () => {
    const out = attributeCustomer([inv("A", "2026-11-10", 100, 100)], [pay("2026-11-02", "Fonepay", 40), pay("2026-11-10", "Cash", 60)], []);
    expect(brief(out.get("A"))).toEqual([["adjusted", "Advance (Fonepay)", 40], ["money", "Cash", 60]]);
  });

  it("pays an opening balance out of the earliest money before any invoice", () => {
    const out = attributeCustomer([inv("A", "2026-11-01", 100, 100)], [pay("2026-11-03", "Cash", 80), pay("2026-11-09", "Bank", 100)], [{ date: "2026-07-17", order: "1", amount: 80, refund: false }]);
    expect(brief(out.get("A"))).toEqual([["money", "Bank", 100]]);
  });

  it("takes a refund from the return it pays back, not from the payments", () => {
    const out = attributeCustomer(
      [inv("A", "2026-11-01", 100, 100, [atSale("Cash", 100, "2026-11-01")]), inv("B", "2026-11-02", 100, 100)],
      [ret("2026-11-03", 30), pay("2026-11-04", "Bank", 100)],
      [{ date: "2026-11-05", order: "2026-11-05", amount: 30, refund: true }]
    );
    expect(brief(out.get("B"))).toEqual([["money", "Bank", 100]]);
  });

  it("shows a return that clears part of an invoice as returned", () => {
    const out = attributeCustomer([inv("A", "2026-11-01", 100, 25)], [ret("2026-11-03", 25)], []);
    expect(brief(out.get("A"))).toEqual([["returned", "Sales return", 25]]);
  });

  it("keeps the mode of an older payment line that has no payment record", () => {
    const old = { ...inv("A", "2026-11-01", 100, 100), own: [atSale("Cash", 100, "2026-11-01")] };
    expect(brief(attributeCustomer([old], [], []).get("A"))).toEqual([["money", "Cash", 100]]);
  });

  it("lets a payment line the invoice does not need clear the older invoice the app gave it to", () => {
    const newer = { ...inv("B", "2026-11-05", 100, 0), own: [atSale("Cash", 100, "2026-11-05")] };
    const out = attributeCustomer([inv("A", "2026-11-01", 100, 100), newer], [], []);
    expect(brief(out.get("A"))).toEqual([["money", "Cash", 100]]);
    expect(brief(out.get("B"))).toEqual([]);
  });

  it("says it can't tell when nothing shows how an invoice was paid", () => {
    expect(brief(attributeCustomer([inv("A", "2026-11-01", 100, 30)], [], []).get("A"))).toEqual([["unknown", OTHER_CREDIT, 30]]);
  });

  it("never shows more than the invoice's saved paid figure, and never less", () => {
    const out = attributeCustomer(
      [inv("A", "2026-11-01", 100, 30, [atSale("Cash", 100, "2026-11-01")]), inv("B", "2026-11-02", 50, 50), inv("C", "2026-11-03", 80, 0)],
      [pay("2026-11-04", "Cash", 20)],
      []
    );
    expect(brief(out.get("A"))).toEqual([["money", "Cash", 30]]);
    // Money from 1 November that A did not need was already held when B was raised the next day.
    expect(brief(out.get("B"))).toEqual([["adjusted", "Advance (Cash)", 50]]);
    expect(brief(out.get("C"))).toEqual([]);
  });

  it("says so when an allocation has no payment line behind it", () => {
    const out = attributeCustomer([{ ...inv("A", "2026-11-01", 100, 100), ownAllocated: 100 }], [], []);
    expect(brief(out.get("A"))).toEqual([["unknown", UNMATCHED, 100]]);
  });

  it("adds up to the paisa", () => {
    const out = attributeCustomer([inv("A", "2026-11-01", 0.3, 0.3)], [pay("2026-11-02", "Cash", 0.1, "1"), pay("2026-11-02", "Bank", 0.2, "2")], []);
    expect(brief(out.get("A"))).toEqual([["money", "Cash", 0.1], ["money", "Bank", 0.2]]);
  });
});

const report: ReportInvoice[] = [
  { id: "1", number: "S-1", date: "2026-11-01", customerId: "c", customer: "A", total: 100, parts: [atSale("Cash", 60, "2026-11-01"), { kind: "money", label: "Fonepay", amount: 15, date: "2026-11-20", atSale: false }] },
  { id: "2", number: "S-2", date: "2026-11-09", customerId: "c", customer: "A", total: 200, parts: [atSale(NO_MODE, 120, "2026-11-09"), { kind: "adjusted", label: "Advance (Cash)", amount: 30, date: "2026-11-02", atSale: false }, { kind: "returned", label: "Sales return", amount: 10, date: "2026-11-10", atSale: false }] },
];

describe("the report's figures", () => {
  it("adds up: invoiced = modes + advance or adjusted + returned + unpaid, in both views", () => {
    for (const basis of ["today", "sale"] as const) {
      const f = addUp(report, basis);
      const parts = Object.values(f.modes).reduce((s, v) => s + v, 0) + f.adjusted + f.returned + f.unknown + f.unpaid;
      expect(parts).toBeCloseTo(f.invoiced, 6);
    }
    expect(addUp(report, "today")).toEqual({ invoiced: 300, count: 2, modes: { Cash: 60, Fonepay: 15, [NO_MODE]: 120 }, adjusted: 30, returned: 10, unknown: 0, unpaid: 65 });
    expect(addUp(report, "sale")).toEqual({ invoiced: 300, count: 2, modes: { Cash: 60, [NO_MODE]: 120 }, adjusted: 0, returned: 0, unknown: 0, unpaid: 120 });
  });

  it("orders the mode columns by size, with no mode recorded last", () => {
    expect(modeColumns(addUp(report, "today"))).toEqual(["Cash", "Fonepay", NO_MODE]);
  });

  it("makes the dashboard panel's rows: modes, then adjustments and returns, then unpaid", () => {
    expect(panelRows(addUp(report, "today")).map((r) => [r.label, r.amount])).toEqual([["Cash", 60], ["Fonepay", 15], [NO_MODE, 120], ["Advance or adjusted", 30], ["Returned", 10], ["Unpaid", 65]]);
  });

  it("shows the five biggest modes with the rest as one, leaves out empty extra rows and always shows unpaid", () => {
    const modes = { a: 70, b: 60, c: 50, d: 40, e: 30, f: 20, [NO_MODE]: 10 };
    const rows = panelRows({ invoiced: 280, count: 1, modes, adjusted: 0, returned: 0, unknown: 0, unpaid: 0 });
    expect(rows.map((r) => [r.label, r.amount])).toEqual([["a", 70], ["b", 60], ["c", 50], ["d", 40], ["e", 30], [OTHER_MODES, 30], ["Unpaid", 0]]);
    expect(rows.reduce((s, r) => s + r.amount, 0)).toBe(280);
  });

  it("gives each invoice's amount in a column", () => {
    expect(amountIn(report[0], { type: "mode", label: "Fonepay" }, "today")).toBe(15);
    expect(amountIn(report[0], { type: "mode", label: "Fonepay" }, "sale")).toBe(0);
    expect(amountIn(report[1], { type: "returned" }, "today")).toBe(10);
    expect(unpaidOf(report[0], "today")).toBe(25);
    expect(amountIn(report[0], { type: "invoiced" }, "sale")).toBe(100);
  });

  it("groups by week, Sunday to Saturday, and by day", () => {
    const range = { from: "2026-11-01", to: "2026-11-30" };
    const weeks = groupByPeriod(report, "week", "AD", range);
    expect(weeks.map((w) => [w.key, w.invoices.length])).toEqual([["2026-11-01", 1], ["2026-11-08", 1]]);
    expect(groupByPeriod(report, "day", "AD", range)).toHaveLength(2);
    expect(groupByPeriod(report, "month", "AD", range)).toHaveLength(1);
  });
});
