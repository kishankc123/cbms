import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, expenses, journalEntries, journalLines, paymentAllocations, payments, purchaseBills, vendors } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";
import { addDays } from "@/lib/calendar";
import { allExpenses, listExpenses } from "@/lib/expenses/expense-list";
import { lastGroupBySupplier } from "@/lib/ledger/purchase-group-rules";
import { BILL_LIST, EXPENSE_LIST, parseListQuery, type QueryOf } from "@/lib/list-query";
import { listBills } from "./bill-list";
import { lastGroupsOfSuppliers } from "./form-data";

// The purchase and expense lists read one page at a time, but their totals, search, filters and order cover every record. Each
// answer is compared with the same thing worked out here, the plain way, from all the records.

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

const TODAY = "2026-12-18";
const year = { from: "2026-07-17", to: "2027-07-16" };
const view = { year, calendar: "BS" as const, today: TODAY };
const names = ["Nepal Liquors", "Big Mart", "100% Fresh_Farm"];
const ids: Record<string, string> = {};
type Org = Awaited<ReturnType<typeof createTempOrg>>;
let org: Org;
let other: Org;

type BillQuery = QueryOf<typeof BILL_LIST>;
type ExpenseQuery = QueryOf<typeof EXPENSE_LIST>;
const bq = (over: Partial<BillQuery> = {}): BillQuery => ({ ...parseListQuery(BILL_LIST, {}), size: 25, ...over });
const eq_ = (over: Partial<ExpenseQuery> = {}): ExpenseQuery => ({ ...parseListQuery(EXPENSE_LIST, {}), size: 25, ...over });
const inYear = (d: string) => d >= year.from && d <= year.to;
const round = (n: number) => Math.round(n * 100) / 100;

type Bill = { number: string; vendor: string | null; description: string | null; date: string; due: string | null; total: number; paid: number; status: "open" | "partially_paid" | "paid" | "void"; type: "cash" | "credit"; pending: boolean; modes: string[]; group: string | null; item: boolean };
type Expense = { number: string; vendor: string | null; payee: string | null; date: string; due: string | null; net: number; vat: number; tds: number; paid: number; status: "unpaid" | "partially_paid" | "paid" | "void"; category: string; mode: string | null };
let bills: Bill[];
let spent: Expense[];
let categories: { id: string; code: string; name: string }[];

const billName = (b: Bill) => b.vendor ?? b.description ?? "";
const billState = (b: Bill) => (b.status === "void" || b.status === "paid" ? b.status : b.due && b.due < TODAY ? "overdue" : b.status === "open" ? "unpaid" : b.status);
const newestBill = (a: Bill, b: Bill) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.number < b.number ? 1 : -1);
const no = (e: Expense) => Number(e.number.slice(4));
const total = (e: Expense) => round(e.net + e.vat);
const newestExpense = (a: Expense, b: Expense) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : no(b) - no(a));

/** Every page in turn, to prove nothing is repeated or missed between pages. */
async function everyPage<R>(read: (page: number) => Promise<{ rows: R[]; matching: number }>) {
  const out: R[] = [];
  for (let page = 1; ; page++) {
    const l = await read(page);
    out.push(...l.rows);
    if (out.length >= l.matching || l.rows.length === 0) return out;
  }
}
const billsOf = async (q: BillQuery) => (await everyPage((page) => listBills(org.tenantId, "credit", { ...q, page }, view))).map((r) => r.billNumber);
const expensesOf = async (q: ExpenseQuery) => (await everyPage((page) => listExpenses(org.tenantId, { ...q, page }, view))).map((r) => r.expenseNumber);

beforeAll(async () => {
  org = await createTempOrg("ZZ Bill List");
  other = await createTempOrg("ZZ Bill List Other");
  const t = { tenantId: org.tenantId };
  for (const v of await db.insert(vendors).values(names.map((name) => ({ ...t, name }))).returning()) ids[v.name] = v.id;
  const chart = await db.select().from(accounts).where(eq(accounts.tenantId, org.tenantId));
  const cash = chart.find((a) => a.code === "1000")!;
  categories = chart.filter((a) => a.category === "expense").slice(0, 3);

  bills = Array.from({ length: 72 }, (_, i) => {
    const status = (["paid", "open", "partially_paid", "paid", "void"] as const)[i % 5];
    const date = i < 64 ? addDays("2026-08-01", i * 2 - (i % 3)) : addDays("2026-05-01", i);
    const amount = 400 + ((i * 613) % 8000) + 0.5;
    // One paid bill has no payment behind it, and its amount paid was never filled in, as on old records.
    const bare = i === 15;
    return {
      number: `B-${String(i + 1).padStart(3, "0")}`,
      vendor: i % 7 === 6 ? null : names[i % 3],
      description: i % 7 === 6 ? (i % 2 ? "Market vegetables" : null) : "Goods",
      date,
      due: i % 4 === 1 ? addDays(date, 20) : null,
      total: amount,
      paid: bare ? 0 : status === "paid" ? amount : status === "partially_paid" ? 150 : 0,
      status,
      type: i % 12 === 11 ? "cash" : "credit",
      pending: i % 9 === 1,
      modes: bare ? [] : status === "paid" ? (i % 2 ? ["Cash"] : ["Cash", "Fonepay"]) : status === "partially_paid" ? ["Card"] : [],
      group: i % 3 === 0 ? null : categories[i % 2].id,
      item: i % 6 === 0,
    };
  });
  const made = await db
    .insert(purchaseBills)
    .values(
      bills.map((b) => ({
        ...t,
        vendorId: b.vendor && ids[b.vendor],
        billNumber: b.number,
        billDate: b.date,
        dueDate: b.due,
        description: b.description,
        subtotal: b.total.toFixed(2),
        total: b.total.toFixed(2),
        amountPaid: b.paid.toFixed(2),
        status: b.status,
        purchaseType: b.type,
        detailsPending: b.pending,
        // The first line has no group and no item, so a rule that only looked at it would be caught.
        lineItems: [
          { itemId: "", categoryId: null, description: "first", rate: 1, quantity: 1, discount: 0 },
          ...(b.group || b.item ? [{ itemId: b.item ? ids[names[0]] : null, categoryId: b.group, description: "second", rate: 1, quantity: 1, discount: 0 }] : []),
        ],
      }))
    )
    .returning();
  const byNumber = new Map(made.map((m) => [m.billNumber, m.id]));
  const paying = bills.flatMap((b) => [...b.modes.map((mode) => ({ b, mode, status: "posted" as const })), ...(b.status === "open" ? [{ b, mode: "Cheque", status: "voided" as const }] : [])]);
  const paid = await db
    .insert(payments)
    .values(paying.map((p, i) => ({ ...t, paymentNumber: `ZZ-${i}`, direction: "money_out" as const, paymentType: "supplier_payment" as const, paymentDate: p.b.date, accountId: cash.id, amount: "1", paymentModeName: p.mode, status: p.status, createdBy: org.userId })))
    .returning();
  const paymentId = new Map(paid.map((p) => [p.paymentNumber, p.id]));
  await db.insert(paymentAllocations).values(paying.map((p, i) => ({ paymentId: paymentId.get(`ZZ-${i}`)!, targetType: "purchase_bill" as const, targetId: byNumber.get(p.b.number)!, allocatedAmount: "1" })));

  spent = Array.from({ length: 70 }, (_, i) => {
    const status = (["paid", "unpaid", "partially_paid", "void"] as const)[i % 4];
    const date = i < 62 ? addDays("2026-08-05", (i % 50) * 3) : addDays("2026-05-01", i);
    const net = 300 + ((i * 431) % 5000) + 0.25;
    const vat = i % 2 ? round(net * 0.13) : 0;
    const tds = i % 5 === 0 ? 15 : 0;
    const payable = round(net + vat - tds);
    // Numbers on both sides of 10,000, where sorting them as text goes wrong.
    return { number: `EXP-${9960 + i}`, vendor: i % 3 ? names[i % 3] : null, payee: i % 3 ? null : i % 2 ? "Landlord" : null, date, due: i % 5 === 2 ? addDays(date, 10) : null, net, vat, tds, paid: status === "paid" ? payable : status === "partially_paid" ? 50 : 0, status, category: categories[i % 3].id, mode: status === "paid" ? "Fonepay" : null };
  });
  const rows = await db
    .insert(expenses)
    .values(
      spent.map((e) => ({
        ...t,
        expenseNumber: e.number,
        expenseDate: e.date,
        dueDate: e.due,
        categoryAccountId: e.category,
        vendorId: e.vendor && ids[e.vendor],
        payeeName: e.payee,
        taxableAmount: e.net.toFixed(2),
        subtotal: e.net.toFixed(2),
        vatAmount: e.vat.toFixed(2),
        tdsAmount: e.tds.toFixed(2),
        total: total(e).toFixed(2),
        amountPayable: round(total(e) - e.tds).toFixed(2),
        amountPaid: e.paid.toFixed(2),
        status: e.status,
      }))
    )
    .returning();
  const settled = rows.filter((r) => r.status === "paid");
  const entries = await db.insert(journalEntries).values(settled.map((r) => ({ ...t, entryDate: r.expenseDate, description: "Expense", sourceType: "expense" as const, sourceId: r.id, createdBy: org.userId }))).returning();
  await db.insert(journalLines).values(
    entries.flatMap((e) => {
      const r = settled.find((x) => x.id === e.sourceId)!;
      return [
        { journalEntryId: e.id, accountId: r.categoryAccountId, debitAmount: r.amountPaid, creditAmount: "0" },
        { journalEntryId: e.id, accountId: cash.id, debitAmount: "0", creditAmount: r.amountPaid, paymentModeName: "Fonepay" },
      ];
    })
  );

  const [theirs] = await db.select().from(accounts).where(and(eq(accounts.tenantId, other.tenantId), eq(accounts.category, "expense"))).limit(1);
  await db.insert(purchaseBills).values({ tenantId: other.tenantId, billNumber: "OTHER", billDate: "2026-09-01", subtotal: "999999", total: "999999", status: "open" });
  await db.insert(expenses).values({ tenantId: other.tenantId, expenseNumber: "OTHER", expenseDate: "2026-09-01", categoryAccountId: theirs.id, taxableAmount: "999999", subtotal: "999999", total: "999999", amountPayable: "999999" });
});
afterAll(async () => {
  for (const o of [org, other]) {
    if (!o) continue;
    await db.delete(payments).where(eq(payments.tenantId, o.tenantId));
    await db.delete(purchaseBills).where(eq(purchaseBills.tenantId, o.tenantId));
    await db.delete(expenses).where(eq(expenses.tenantId, o.tenantId));
    await o.remove();
  }
});

describe("purchases, a page at a time", () => {
  const mine = () => bills.filter((b) => b.type === "credit" && inYear(b.date));
  const numbers = (f: (b: Bill) => boolean) => mine().filter(f).sort(newestBill).map((b) => b.number);

  it("pages through the year newest first, and adds up all of it", async () => {
    expect(await billsOf(bq())).toEqual(numbers(() => true));
    const l = await listBills(org.tenantId, "credit", bq({ page: 2, state: "paid" }), view);
    const live = mine().filter((b) => b.status !== "void");
    const owing = (b: Bill) => (b.status === "paid" ? 0 : Math.max(b.total - b.paid, 0));
    const sum = (rows: Bill[], f: (b: Bill) => number) => round(rows.reduce((s, b) => s + f(b), 0));
    expect(l.summary).toEqual({ total: sum(live, (b) => b.total), paid: sum(live, (b) => (b.status === "paid" ? b.total : b.paid)), outstanding: sum(live, owing), overdue: sum(live.filter((b) => billState(b) === "overdue"), owing) });
    expect(l.summary.overdue).toBeGreaterThan(0);
    expect(l.hidden).toBe(bills.filter((b) => b.type === "credit" && !inYear(b.date)).length);
    expect(l.year).toEqual({ count: mine().length, total: expect.closeTo(l.summary.total, 2) });

    const month = l.months[1];
    const m = await listBills(org.tenantId, "credit", bq({ month: month.key }), view);
    expect(m).toMatchObject({ month: month.key, matching: month.count });
    expect(m.summary.total).toBeCloseTo(month.total, 2);
  });

  it("keeps consumable and stockable purchases apart", async () => {
    const l = await listBills(org.tenantId, "cash", bq(), view);
    expect(l.rows.map((r) => r.billNumber)).toEqual(bills.filter((b) => b.type === "cash" && inYear(b.date)).sort(newestBill).map((b) => b.number));
  });

  it("searches and filters every bill", async () => {
    expect(await billsOf(bq({ search: "big mart" }))).toEqual(numbers((b) => b.vendor === "Big Mart"));
    expect(await billsOf(bq({ search: "vegetables" }))).toEqual(numbers((b) => billName(b).includes("vegetables")));
    expect(await billsOf(bq({ search: "h_f" }))).toEqual(numbers((b) => b.vendor === names[2]));
    // A supplier's bill is listed by the supplier, so its description is not searched.
    expect(await billsOf(bq({ search: "Goods" }))).toEqual([]);
    for (const state of ["paid", "unpaid", "partially_paid", "overdue", "void"] as const) expect(await billsOf(bq({ state }))).toEqual(numbers((b) => billState(b) === state));
    expect(await billsOf(bq({ state: "pending" }))).toEqual(numbers((b) => b.pending && b.status !== "void"));
    expect(await billsOf(bq({ pickId: ids["Big Mart"], from: "2026-09-01", to: "2026-10-15" }))).toEqual(numbers((b) => b.vendor === "Big Mart" && b.date >= "2026-09-01" && b.date <= "2026-10-15"));
  });

  it("says how each was paid, what it waits for, and sorts by it across pages", async () => {
    const rows = await everyPage((page) => listBills(org.tenantId, "credit", bq({ page, sort: "mode" }), view));
    const label = (b: Bill) => (b.status === "void" ? "Void" : [...b.modes, ...(b.status === "paid" ? [] : ["Credit"])].join(", ") || "Paid");
    for (const r of rows) {
      const b = bills.find((x) => x.number === r.billNumber)!;
      expect(r).toMatchObject({ name: billName(b), hasSupplier: b.vendor !== null, total: b.total, state: billState(b), detailsPending: b.pending, hasItems: b.item });
      if (b.status !== "void") expect([...r.modes].sort().join(", ") || "Paid").toBe(label(b));
    }
    const labels = rows.map((r) => label(bills.find((x) => x.number === r.billNumber)!));
    expect(labels).toEqual([...labels].sort());
    expect(new Set(labels)).toEqual(new Set(["Card, Credit", "Cash", "Cash, Fonepay", "Credit", "Paid", "Void"]));
  });

  it("remembers the group last used for each supplier", async () => {
    const all = await db.select().from(purchaseBills).where(and(eq(purchaseBills.tenantId, org.tenantId), eq(purchaseBills.purchaseType, "credit"))).orderBy(desc(purchaseBills.billDate), desc(purchaseBills.billNumber));
    const groups = await lastGroupsOfSuppliers(org.tenantId);
    expect(groups).toEqual(lastGroupBySupplier(all));
    expect(Object.keys(groups).length).toBeGreaterThan(0);
  });
});

describe("expenses, a page at a time", () => {
  const mine = () => spent.filter((e) => inYear(e.date));
  const numbers = (f: (e: Expense) => boolean) => mine().filter(f).sort(newestExpense).map((e) => e.number);
  const payee = (e: Expense) => e.vendor ?? e.payee ?? "—";

  it("pages through the year newest first, and adds up all of it", async () => {
    expect(await expensesOf(eq_())).toEqual(numbers(() => true));
    const l = await listExpenses(org.tenantId, eq_({ page: 2, state: "paid" }), view);
    const sum = (rows: Expense[], f: (e: Expense) => number) => round(rows.reduce((s, e) => s + f(e), 0));
    const owed = mine().filter((e) => e.status === "unpaid" || e.status === "partially_paid");
    const owing = (e: Expense) => total(e) - e.tds - e.paid;
    expect(l.summary).toEqual({ total: sum(mine().filter((e) => e.status !== "void"), total), paid: sum(mine().filter((e) => e.status === "paid"), total), unpaid: sum(owed, owing), overdue: sum(owed.filter((e) => e.due && e.due < TODAY), owing) });
    expect(l.summary.overdue).toBeGreaterThan(0);
    expect(l.hidden).toBe(spent.length - mine().length);
    const month = l.months[0];
    expect(await listExpenses(org.tenantId, eq_({ month: month.key }), view)).toMatchObject({ month: month.key, matching: month.count, summary: { total: expect.closeTo(month.total, 2) } });
  });

  it("searches, filters and sorts every expense, 10,000 after 9,999", async () => {
    expect(await expensesOf(eq_({ search: "landlord" }))).toEqual(numbers((e) => payee(e) === "Landlord"));
    expect(await expensesOf(eq_({ search: "EXP-1000" }))).toEqual(numbers((e) => e.number.startsWith("EXP-1000")));
    for (const state of ["paid", "unpaid", "partially_paid", "void"] as const) expect(await expensesOf(eq_({ state }))).toEqual(numbers((e) => e.status === state));
    expect(await expensesOf(eq_({ pickId: categories[1].id }))).toEqual(numbers((e) => e.category === categories[1].id));
    expect(await expensesOf(eq_({ sort: "number" }))).toEqual(mine().sort((a, b) => no(a) - no(b)).map((e) => e.number));
    expect(await expensesOf(eq_({ sort: "total", dir: "desc" }))).toEqual(mine().sort((a, b) => total(b) - total(a) || no(b) - no(a)).map((e) => e.number));
    const code = (e: Expense) => categories.find((c) => c.id === e.category)!.code;
    expect(await expensesOf(eq_({ sort: "category" }))).toEqual(mine().sort((a, b) => (code(a) < code(b) ? -1 : code(a) > code(b) ? 1 : no(a) - no(b))).map((e) => e.number));
  });

  it("exports every expense that matches, as the list shows it", async () => {
    const rows = await allExpenses(org.tenantId, eq_({ page: 2, sort: "number", search: "EXP" }), view);
    expect(rows.map((r) => r.expenseNumber)).toEqual(mine().sort((a, b) => no(a) - no(b)).map((e) => e.number));
    for (const r of rows) {
      const e = spent.find((x) => x.number === r.expenseNumber)!;
      const c = categories.find((x) => x.id === e.category)!;
      expect(r).toMatchObject({ payee: payee(e), category: `${c.code} — ${c.name}`, description: "", subtotal: e.net, tax: expect.closeTo(e.vat + e.tds, 2), total: total(e), amountPaid: e.paid, status: e.status, dueDate: e.due, modes: e.mode ? [e.mode] : [] });
    }
  });
});
