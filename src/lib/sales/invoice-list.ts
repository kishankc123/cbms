import { and, asc, count, desc, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, journalEntries, journalLines, paymentAllocations, payments, salesInvoices } from "@/db/schema";
import type { INVOICE_LIST, QueryOf } from "@/lib/list-query";
import { amountContains, likeText, listScope, paidStateSql, readPage, yearFigures, type ListFrame, type ListView, type PaidState } from "@/lib/list-scope";
import { paymentModesByInvoice } from "./invoice-payment-modes";

export type InvoiceRow = {
  id: string;
  invoiceNumber: string;
  customerName: string;
  invoiceDate: string;
  total: number;
  state: PaidState;
  /** How it was paid: the mode of each payment received (Cash, Fonepay, ...). */
  modes: string[];
};
export type InvoiceList = ListFrame & {
  rows: InvoiceRow[];
  /** For the month picked, else the year. The search and the filters do not change them. */
  summary: { total: number; received: number; outstanding: number; overdue: number };
};

/** The payment modes of each invoice as one piece of text, to sort by. The same payments as paymentModesByInvoice. */
const modesSubquery = (tenantId: string) => sql`(
  select invoice_id, string_agg(distinct label, ', ' order by label) as label from (
    select je.source_id as invoice_id, coalesce(jl.payment_mode_name, a.name) as label
    from ${journalLines} jl join ${journalEntries} je on je.id = jl.journal_entry_id join ${accounts} a on a.id = jl.account_id
    where je.tenant_id = ${tenantId} and je.source_type = 'receipt' and not je.is_reversed and je.reversal_of_id is null and jl.debit_amount > 0
    union all
    select pa.target_id, coalesce(p.payment_mode_name, a.name)
    from ${paymentAllocations} pa join ${payments} p on p.id = pa.payment_id join ${accounts} a on a.id = p.account_id
    where p.tenant_id = ${tenantId} and p.origin = 'standalone' and p.status <> 'voided' and pa.target_type = 'sales_invoice'
  ) m group by invoice_id
) as paid_by`;

/** One page of the invoice list with its totals. Only the rows of that page are read; the totals are added up by the database. */
export async function listInvoices(tenantId: string, q: QueryOf<typeof INVOICE_LIST>, view: ListView): Promise<InvoiceList> {
  const t = salesInvoices;
  const mine = eq(t.tenantId, tenantId);
  const { month, inYear, inScope, inDates } = listScope(t.invoiceDate, mine, q, view);
  const state = paidStateSql(t.status, t.dueDate, view.today);
  const where = and(
    inDates,
    q.pickId ? eq(t.customerId, q.pickId) : undefined,
    q.state ? sql`${state} = ${q.state}` : undefined,
    q.search ? or(ilike(t.invoiceNumber, likeText(q.search)), ilike(customers.name, likeText(q.search)), amountContains(t.total, q.search)) : undefined
  );

  const way = q.dir === "desc" ? desc : asc;
  const newestFirst = [desc(t.invoiceDate), desc(t.invoiceNumber), desc(t.id)];
  const order = {
    date: [way(t.invoiceDate), way(t.invoiceNumber), way(t.id)],
    number: [way(t.invoiceNumber), ...newestFirst],
    party: [way(sql`lower(${customers.name})`), ...newestFirst],
    total: [way(t.total), ...newestFirst],
    mode: [way(sql`case when ${t.status} = 'void' then 'Void' else coalesce(paid_by.label, 'Unpaid') end`), ...newestFirst],
  };
  const read = (limit: number, offset: number) => {
    const base = db
      .select({ id: t.id, invoiceNumber: t.invoiceNumber, customerName: customers.name, invoiceDate: t.invoiceDate, total: t.total, state })
      .from(t)
      .innerJoin(customers, eq(customers.id, t.customerId))
      .$dynamic();
    return (q.sort === "mode" ? base.leftJoin(modesSubquery(tenantId), sql`paid_by.invoice_id = ${t.id}`) : base)
      .where(where)
      .orderBy(...(q.sort ? order[q.sort] : newestFirst))
      .limit(limit)
      .offset(offset);
  };

  const live = sql`${t.status} <> 'void'`;
  const owing = sql`greatest(${t.total} - ${t.amountPaid}, 0)`;
  const [{ rows, page, matching }, figures, [sums]] = await Promise.all([
    readPage(q, read, db.select({ matching: count() }).from(t).innerJoin(customers, eq(customers.id, t.customerId)).where(where)),
    yearFigures(t, t.invoiceDate, t.total, live, mine, inYear, view),
    db
      .select({
        total: sql<string>`coalesce(sum(${t.total}) filter (where ${live}), 0)`,
        received: sql<string>`coalesce(sum(${t.amountPaid}) filter (where ${live}), 0)`,
        outstanding: sql<string>`coalesce(sum(${owing}) filter (where ${live}), 0)`,
        overdue: sql<string>`coalesce(sum(${owing}) filter (where ${state} = 'overdue'), 0)`,
      })
      .from(t)
      .where(inScope),
  ]);
  const modes = await paymentModesByInvoice(tenantId, rows.map((r) => r.id));
  return {
    ...figures,
    rows: rows.map((r) => ({ ...r, total: Number(r.total), modes: modes[r.id] ?? [] })),
    page,
    matching,
    month,
    summary: { total: Number(sums.total), received: Number(sums.received), outstanding: Number(sums.outstanding), overdue: Number(sums.overdue) },
  };
}
