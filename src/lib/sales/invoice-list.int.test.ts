import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, journalEntries, journalLines, salesInvoices } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";
import { addDays } from "@/lib/calendar";
import { getInvoiceNumbering } from "./entry-data";
import { INVOICE_LIST, parseListQuery, type QueryOf } from "@/lib/list-query";
import { listInvoices } from "./invoice-list";

type InvoiceListQuery = QueryOf<typeof INVOICE_LIST>;

// The invoice list reads one page at a time, but its totals, search, filters and order cover every invoice.

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

const TODAY = "2026-12-18";
const year = { from: "2026-07-17", to: "2027-07-16" };
const view = { year, calendar: "BS" as const, today: TODAY };
let org: Awaited<ReturnType<typeof createTempOrg>>;
let other: Awaited<ReturnType<typeof createTempOrg>>;
type Made = { number: string; name: string; date: string; due: string | null; total: number; paid: number; status: "sent" | "partially_paid" | "paid" | "void"; mode: string | null };
let made: Made[];
const names = ["Cash Sale", "Dj Neer", "KARMA SIR", "100% Juice_Bar"];
const ids: Record<string, string> = {};

const q = (over: Partial<InvoiceListQuery> = {}): InvoiceListQuery => ({ ...parseListQuery(INVOICE_LIST, {}), size: 25, ...over });
const stateOf = (m: Made) => (m.status === "void" || m.status === "paid" ? m.status : m.due && m.due < TODAY ? "overdue" : m.status === "sent" ? "unpaid" : m.status);
const inYear = (m: Made) => m.date >= year.from && m.date <= year.to;
const newest = (a: Made, b: Made) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.number < b.number ? 1 : -1);
const sum = (rows: Made[], f: (m: Made) => number) => Math.round(rows.filter((m) => m.status !== "void").reduce((s, m) => s + f(m), 0) * 100) / 100;

/** Every page in turn, to prove nothing is repeated or missed between pages. */
async function everyPage(query: InvoiceListQuery) {
  const out: string[] = [];
  for (let page = 1; ; page++) {
    const l = await listInvoices(org.tenantId, { ...query, page }, view);
    out.push(...l.rows.map((r) => r.invoiceNumber));
    if (out.length >= l.matching || l.rows.length === 0) return out;
  }
}

beforeAll(async () => {
  org = await createTempOrg("ZZ Invoice List");
  other = await createTempOrg("ZZ Invoice List Other");
  for (const name of names) [{ id: ids[name] }] = await db.insert(customers).values({ tenantId: org.tenantId, name }).returning();
  made = Array.from({ length: 70 }, (_, i) => {
    const status = (["paid", "sent", "partially_paid", "paid", "void"] as const)[i % 5];
    const total = 500 + ((i * 737) % 9000) + 0.25;
    const date = i < 64 ? addDays("2026-08-20", i * 2 - (i % 3)) : addDays("2026-06-01", i);
    return { number: `INV/${String(i + 1).padStart(4, "0")}/83/84`, name: names[i % 4], date, due: i % 4 === 1 ? addDays(date, 15) : null, total, paid: status === "paid" ? total : status === "partially_paid" ? 100 : 0, status, mode: status === "paid" ? ["Cash", "Fonepay", "Card"][i % 3] : null };
  });
  const rows = await db
    .insert(salesInvoices)
    .values(made.map((m) => ({ tenantId: org.tenantId, customerId: ids[m.name], invoiceNumber: m.number, invoiceDate: m.date, dueDate: m.due, subtotal: m.total.toFixed(2), total: m.total.toFixed(2), amountPaid: m.paid.toFixed(2), status: m.status })))
    .returning();
  const [cash] = await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, "1000")));
  const [sales] = await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.category, "income"))).limit(1);
  const paid = rows.filter((r) => made.find((m) => m.number === r.invoiceNumber)!.mode);
  const entries = await db.insert(journalEntries).values(paid.map((r) => ({ tenantId: org.tenantId, entryDate: r.invoiceDate, description: "Receipt", sourceType: "receipt" as const, sourceId: r.id, createdBy: org.userId }))).returning();
  await db.insert(journalLines).values(
    entries.flatMap((e) => {
      const r = paid.find((p) => p.id === e.sourceId)!;
      return [
        { journalEntryId: e.id, accountId: cash.id, debitAmount: r.total, creditAmount: "0", paymentModeName: made.find((m) => m.number === r.invoiceNumber)!.mode },
        { journalEntryId: e.id, accountId: sales.id, debitAmount: "0", creditAmount: r.total },
      ];
    })
  );
  const [c] = await db.insert(customers).values({ tenantId: other.tenantId, name: "Dj Neer" }).returning();
  await db.insert(salesInvoices).values({ tenantId: other.tenantId, customerId: c.id, invoiceNumber: "OTHER/1", invoiceDate: "2026-09-01", subtotal: "999999", total: "999999", status: "sent" });
});
afterAll(async () => {
  for (const o of [org, other]) {
    await db.delete(salesInvoices).where(eq(salesInvoices.tenantId, o.tenantId));
    await o.remove();
  }
});

describe("the invoice list, a page at a time", () => {
  it("pages through the year newest first, with nothing repeated or missed", async () => {
    const l = await listInvoices(org.tenantId, q(), view);
    const mine = made.filter(inYear);
    expect(l.rows).toHaveLength(25);
    expect(l).toMatchObject({ page: 1, matching: mine.length, hidden: made.length - mine.length });
    expect(await everyPage(q())).toEqual([...mine].sort(newest).map((m) => m.number));
  });

  it("adds up the whole year, not the page, and the month picked when there is one", async () => {
    const mine = made.filter(inYear);
    const owing = (m: Made) => m.total - m.paid;
    const l = await listInvoices(org.tenantId, q({ page: 2, state: "paid" }), view);
    expect(l.summary).toEqual({ total: sum(mine, (m) => m.total), received: sum(mine, (m) => m.paid), outstanding: sum(mine, owing), overdue: sum(mine.filter((m) => stateOf(m) === "overdue"), owing) });
    expect(l.months.reduce((s, m) => s + m.count, 0)).toBe(mine.length);
    expect(l.year.total).toBeCloseTo(l.summary.total, 2);

    const month = l.months[1];
    const m = await listInvoices(org.tenantId, q({ month: month.key }), view);
    expect(m).toMatchObject({ month: month.key, matching: month.count });
    expect(m.summary.total).toBeCloseTo(month.total, 2);
    expect(m.year).toEqual(l.year);
    // A month of another year is ignored, not shown as an empty list.
    expect(await listInvoices(org.tenantId, q({ month: "2025-11-17" }), view)).toMatchObject({ month: "", matching: mine.length });
  });

  it("searches and filters every invoice, not only the page", async () => {
    const mine = made.filter(inYear);
    const numbers = (f: (m: Made) => boolean) => mine.filter(f).sort(newest).map((m) => m.number);
    expect(await everyPage(q({ search: "dj neer" }))).toEqual(numbers((m) => m.name === "Dj Neer"));
    expect(await everyPage(q({ search: "/0012/" }))).toEqual(["INV/0012/83/84"]);
    // % and _ are ordinary letters, and an amount is found with its commas.
    expect(await everyPage(q({ search: "100%" }))).toEqual(numbers((m) => m.name.includes("100%")));
    expect(await everyPage(q({ search: "t_" }))).toEqual([]);
    const big = mine.find((m) => m.total > 5000)!;
    expect(await everyPage(q({ search: big.total.toLocaleString("en-US", { minimumFractionDigits: 2 }) }))).toContain(big.number);
    for (const state of ["paid", "unpaid", "partially_paid", "overdue", "void"] as const) expect(await everyPage(q({ state }))).toEqual(numbers((m) => stateOf(m) === state));
    expect(await everyPage(q({ pickId: ids["KARMA SIR"], from: "2026-09-01", to: "2026-10-15" }))).toEqual(numbers((m) => m.name === "KARMA SIR" && m.date >= "2026-09-01" && m.date <= "2026-10-15"));
  });

  it("sorts across pages, also by mode of payment", async () => {
    const mine = made.filter(inYear);
    const by = async (sort: InvoiceListQuery["sort"], dir: "asc" | "desc") => (await everyPage(q({ sort, dir }))).map((n) => mine.find((m) => m.number === n)!);
    expect((await by("total", "desc")).map((m) => m.total)).toEqual(mine.map((m) => m.total).sort((a, b) => b - a));
    expect((await by("number", "asc")).map((m) => m.number)).toEqual(mine.map((m) => m.number).sort());
    const label = (m: Made) => (m.status === "void" ? "Void" : (m.mode ?? "Unpaid"));
    const modes = (await by("mode", "asc")).map(label);
    expect(modes).toHaveLength(mine.length);
    expect(modes).toEqual([...modes].sort());
    expect(new Set(modes)).toEqual(new Set(["Card", "Cash", "Fonepay", "Unpaid", "Void"]));
  });

  it("shows the last page when the page asked for is gone", async () => {
    const l = await listInvoices(org.tenantId, q({ page: 99 }), view);
    expect(l.page).toBe(Math.ceil(l.matching / 25));
    expect(l.rows.length).toBeGreaterThan(0);
    expect(await listInvoices(org.tenantId, q({ page: 3, search: "no such thing" }), view)).toMatchObject({ page: 1, matching: 0, rows: [] });
  });

  it("offers the next free number from every year, though the list shows one", async () => {
    expect((await getInvoiceNumbering(org.tenantId)).invoiceNumbering.nextSequence).toBe(71);
  });
});
