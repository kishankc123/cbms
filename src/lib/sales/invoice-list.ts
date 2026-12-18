import { and, asc, count, desc, eq, gte, ilike, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, journalEntries, journalLines, paymentAllocations, payments, salesInvoices } from "@/db/schema";
import { monthRange, type CalendarSystem, type DateRange } from "@/lib/calendar";
import { monthTotals, type MonthTotal } from "@/lib/month-totals";
import { pageCount } from "@/lib/paging";
import { paymentModesByInvoice } from "./invoice-payment-modes";
import type { InvoiceListQuery, InvoiceState } from "./invoice-list-query";

export type InvoiceRow = {
  id: string;
  invoiceNumber: string;
  customerName: string;
  invoiceDate: string;
  total: number;
  state: InvoiceState;
  /** How it was paid: the mode of each payment received (Cash, Fonepay, ...). */
  modes: string[];
};
export type InvoiceList = {
  rows: InvoiceRow[];
  /** The page shown: the last one when the page asked for no longer exists. */
  page: number;
  /** How many invoices match, on every page together. */
  matching: number;
  /** The month picked, or "" when it is not a month of this year. */
  month: string;
  months: MonthTotal[];
  /** Everything in the year picked in the top bar, void invoices included. */
  year: { count: number; total: number };
  /** Invoices left out because they are dated in another year. */
  hidden: number;
  /** For the month picked, else the year. The search and the filters do not change them. */
  summary: { total: number; received: number; outstanding: number; overdue: number };
};

// The same states the badges show: an unpaid or part-paid invoice past its due date is overdue.
const stateSql = (today: string) => sql<InvoiceState>`case
  when ${salesInvoices.status} = 'void' then 'void'
  when ${salesInvoices.status} = 'paid' then 'paid'
  when ${salesInvoices.status} = 'overdue' or ${salesInvoices.dueDate} < ${today}::date then 'overdue'
  when ${salesInvoices.status} = 'partially_paid' then 'partially_paid'
  else 'unpaid' end`;

const within = (r: DateRange | null) => (r ? [gte(salesInvoices.invoiceDate, r.from), lte(salesInvoices.invoiceDate, r.to)] : []);

function searchSql(search: string): SQL | undefined {
  if (!search) return undefined;
  const like = (s: string) => `%${s.replace(/[\\%_]/g, "\\$&")}%`;
  // An amount is found with or without its thousands separators: "5,400" and "5400".
  const amount = search.replace(/,/g, "");
  return or(
    ilike(salesInvoices.invoiceNumber, like(search)),
    ilike(customers.name, like(search)),
    amount ? sql`${salesInvoices.total}::text like ${like(amount)}` : undefined
  );
}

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
export async function listInvoices(tenantId: string, q: InvoiceListQuery, view: { year: DateRange | null; calendar: CalendarSystem; today: string }): Promise<InvoiceList> {
  const { year, calendar, today } = view;
  const picked = q.month ? monthRange(calendar, q.month) : null;
  const month = picked && (!year || (picked.from <= year.to && picked.to >= year.from)) ? picked : null;
  const mine = eq(salesInvoices.tenantId, tenantId);
  const inYear = and(mine, ...within(year));
  const scope = and(inYear, ...within(month));
  const state = stateSql(today);

  const where = and(
    scope,
    q.from ? gte(salesInvoices.invoiceDate, q.from) : undefined,
    q.to ? lte(salesInvoices.invoiceDate, q.to) : undefined,
    q.customerId ? eq(salesInvoices.customerId, q.customerId) : undefined,
    q.state ? sql`${state} = ${q.state}` : undefined,
    searchSql(q.search)
  );

  const way = q.dir === "desc" ? desc : asc;
  const newestFirst = [desc(salesInvoices.invoiceDate), desc(salesInvoices.invoiceNumber), desc(salesInvoices.id)];
  const order = {
    date: [way(salesInvoices.invoiceDate), way(salesInvoices.invoiceNumber), way(salesInvoices.id)],
    invoiceNumber: [way(salesInvoices.invoiceNumber), ...newestFirst],
    customer: [way(sql`lower(${customers.name})`), ...newestFirst],
    total: [way(salesInvoices.total), ...newestFirst],
    mode: [way(sql`case when ${salesInvoices.status} = 'void' then 'Void' else coalesce(paid_by.label, 'Unpaid') end`), ...newestFirst],
  };

  const readPage = (page: number) => {
    const base = db
      .select({ id: salesInvoices.id, invoiceNumber: salesInvoices.invoiceNumber, customerName: customers.name, invoiceDate: salesInvoices.invoiceDate, total: salesInvoices.total, state })
      .from(salesInvoices)
      .innerJoin(customers, eq(customers.id, salesInvoices.customerId))
      .$dynamic();
    return (q.sort === "mode" ? base.leftJoin(modesSubquery(tenantId), sql`paid_by.invoice_id = ${salesInvoices.id}`) : base)
      .where(where)
      .orderBy(...(q.sort ? order[q.sort] : newestFirst))
      .limit(q.size)
      .offset((page - 1) * q.size);
  };

  const live = sql`${salesInvoices.status} <> 'void'`;
  const owing = sql`greatest(${salesInvoices.total} - ${salesInvoices.amountPaid}, 0)`;
  const [firstRead, [{ matching }], days, [{ all }], [sums]] = await Promise.all([
    readPage(q.page),
    db.select({ matching: count() }).from(salesInvoices).innerJoin(customers, eq(customers.id, salesInvoices.customerId)).where(where),
    db
      .select({ date: salesInvoices.invoiceDate, count: count(), total: sql<string>`coalesce(sum(${salesInvoices.total}) filter (where ${live}), 0)` })
      .from(salesInvoices)
      .where(inYear)
      .groupBy(salesInvoices.invoiceDate),
    db.select({ all: count() }).from(salesInvoices).where(mine),
    db
      .select({
        total: sql<string>`coalesce(sum(${salesInvoices.total}) filter (where ${live}), 0)`,
        received: sql<string>`coalesce(sum(${salesInvoices.amountPaid}) filter (where ${live}), 0)`,
        outstanding: sql<string>`coalesce(sum(${owing}) filter (where ${live}), 0)`,
        overdue: sql<string>`coalesce(sum(${owing}) filter (where ${state} = 'overdue'), 0)`,
      })
      .from(salesInvoices)
      .where(scope),
  ]);

  // The last page can disappear, for example when a filter is added or an invoice leaves it: show the new last page instead.
  const page = Math.min(q.page, pageCount(matching, q.size));
  const found = page === q.page ? firstRead : await readPage(page);
  const modes = await paymentModesByInvoice(tenantId, found.map((r) => r.id));

  const months = monthTotals(days.map((d) => ({ date: d.date, count: d.count, total: Number(d.total) })), calendar, year === null);
  const inYearCount = days.reduce((s, d) => s + d.count, 0);
  return {
    rows: found.map((r) => ({ ...r, total: Number(r.total), modes: modes[r.id] ?? [] })),
    page,
    matching,
    month: month?.from ?? "",
    months,
    year: { count: inYearCount, total: months.reduce((s, m) => s + m.total, 0) },
    hidden: all - inYearCount,
    summary: { total: Number(sums.total), received: Number(sums.received), outstanding: Number(sums.outstanding), overdue: Number(sums.overdue) },
  };
}
