import { and, asc, count, desc, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, expenses, vendors } from "@/db/schema";
import type { EXPENSE_LIST, QueryOf } from "@/lib/list-query";
import { likeText, listScope, readPage, yearFigures, type ListFrame, type ListView } from "@/lib/list-scope";
import { paymentModesByExpense } from "./payment-modes";

export type ExpenseRow = {
  id: string;
  expenseNumber: string;
  expenseDate: string;
  payee: string;
  category: string;
  description: string;
  subtotal: number;
  tax: number;
  total: number;
  amountPayable: number;
  amountPaid: number;
  status: "unpaid" | "partially_paid" | "paid" | "void";
  dueDate: string | null;
  /** How it was paid: the mode of each payment made (Cash, Fonepay, ...). */
  modes: string[];
};
export type ExpenseList = ListFrame & {
  rows: ExpenseRow[];
  /** For the month picked, else the year. The search and the filters do not change them. */
  summary: { total: number; paid: number; unpaid: number; overdue: number };
};

type Query = QueryOf<typeof EXPENSE_LIST>;

/** What a query asks for, and how its rows are read: the list takes one page of them, the export takes all. */
function expenseQuery(tenantId: string, q: Query, view: ListView) {
  const t = expenses;
  const mine = eq(t.tenantId, tenantId);
  const scope = listScope(t.expenseDate, mine, q, view);
  const payee = sql<string>`coalesce(case when ${t.vendorId} is null then ${t.payeeName} else ${vendors.name} end, '—')`;
  const where = and(
    scope.inDates,
    q.pickId ? eq(t.categoryAccountId, q.pickId) : undefined,
    q.state ? eq(t.status, q.state) : undefined,
    q.search ? or(ilike(payee, likeText(q.search)), ilike(t.expenseNumber, likeText(q.search))) : undefined
  );

  const way = q.dir === "desc" ? desc : asc;
  // The shorter number first, so EXP-10000 comes after EXP-9999. Equal values fall back to the number, so the order never jumps about.
  const byNumber = (w: typeof asc) => [w(sql`length(${t.expenseNumber})`), w(t.expenseNumber)];
  const order = {
    date: [way(t.expenseDate), ...byNumber(way)],
    number: byNumber(way),
    category: [way(accounts.code), way(accounts.name), ...byNumber(way)],
    net: [way(t.subtotal), ...byNumber(way)],
    total: [way(t.total), ...byNumber(way)],
  };
  const read = () =>
    db
      .select({
        id: t.id,
        expenseNumber: t.expenseNumber,
        expenseDate: t.expenseDate,
        payee,
        category: sql<string>`${accounts.code} || ' — ' || ${accounts.name}`,
        description: sql<string>`coalesce(${t.description}, '')`,
        subtotal: sql`${t.subtotal}`.mapWith(Number),
        tax: sql`${t.vatAmount} + ${t.tdsAmount} + ${t.otherTaxAmount}`.mapWith(Number),
        total: sql`${t.total}`.mapWith(Number),
        amountPayable: sql`${t.amountPayable}`.mapWith(Number),
        amountPaid: sql`${t.amountPaid}`.mapWith(Number),
        status: t.status,
        dueDate: t.dueDate,
      })
      .from(t)
      .innerJoin(accounts, eq(accounts.id, t.categoryAccountId))
      .leftJoin(vendors, eq(vendors.id, t.vendorId))
      .where(where)
      .orderBy(...(q.sort ? order[q.sort] : [desc(t.expenseDate), ...byNumber(desc)]))
      .$dynamic();
  return { mine, scope, where, read };
}

async function withModes(tenantId: string, rows: Omit<ExpenseRow, "modes">[]): Promise<ExpenseRow[]> {
  const modes = await paymentModesByExpense(tenantId, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, modes: modes[r.id] ?? [] }));
}

/** One page of the expenses, with the totals of all of them. */
export async function listExpenses(tenantId: string, q: Query, view: ListView): Promise<ExpenseList> {
  const t = expenses;
  const { mine, scope, where, read } = expenseQuery(tenantId, q, view);
  const live = sql`${t.status} <> 'void'`;
  const unsettled = sql`${t.status} in ('unpaid', 'partially_paid')`;
  const owing = sql`(${t.amountPayable} - ${t.amountPaid})`;
  const [{ rows, page, matching }, figures, [sums]] = await Promise.all([
    readPage(q, (limit, offset) => read().limit(limit).offset(offset), db.select({ matching: count() }).from(t).leftJoin(vendors, eq(vendors.id, t.vendorId)).where(where)),
    yearFigures(t, t.expenseDate, t.total, live, mine, scope.inYear, view),
    db
      .select({
        total: sql<string>`coalesce(sum(${t.total}) filter (where ${live}), 0)`,
        paid: sql<string>`coalesce(sum(${t.total}) filter (where ${t.status} = 'paid'), 0)`,
        unpaid: sql<string>`coalesce(sum(${owing}) filter (where ${unsettled}), 0)`,
        overdue: sql<string>`coalesce(sum(${owing}) filter (where ${unsettled} and ${t.dueDate} < ${view.today}::date), 0)`,
      })
      .from(t)
      .where(scope.inScope),
  ]);
  return {
    ...figures,
    rows: await withModes(tenantId, rows),
    page,
    matching,
    month: scope.month,
    summary: { total: Number(sums.total), paid: Number(sums.paid), unpaid: Number(sums.unpaid), overdue: Number(sums.overdue) },
  };
}

/** Every expense that matches, on all pages, in the order shown: for the export. */
export async function allExpenses(tenantId: string, q: Query, view: ListView): Promise<ExpenseRow[]> {
  return withModes(tenantId, await expenseQuery(tenantId, q, view).read());
}
