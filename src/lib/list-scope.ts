import { and, count, gte, lte, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { monthRange, type CalendarSystem, type DateRange } from "@/lib/calendar";
import type { ListQuery } from "@/lib/list-query";
import { monthTotals, type MonthTotal } from "@/lib/month-totals";
import { pageCount } from "@/lib/paging";

// The part every paged list does the same way: the year and month it covers, its month strip, and reading one page.

/** The fiscal year picked in the top bar (null for all years), the organization's calendar, and today. */
export type ListView = { year: DateRange | null; calendar: CalendarSystem; today: string };

export type ListFrame = {
  /** The page shown: the last one when the page asked for no longer exists. */
  page: number;
  /** How many records match, on every page together. */
  matching: number;
  /** The month picked, or "" when it is not a month of this year. */
  month: string;
  months: MonthTotal[];
  /** Everything in the year picked in the top bar. Void records are counted but not added up. */
  year: { count: number; total: number };
  /** Records left out because they are dated in another year. */
  hidden: number;
};

const within = (date: PgColumn, r: DateRange | null) => (r ? [gte(date, r.from), lte(date, r.to)] : []);

/** The conditions for the picked year and month, and for the typed dates on top of them. A month of another year is ignored. */
export function listScope(date: PgColumn, mine: SQL | undefined, q: ListQuery, { year, calendar }: ListView) {
  const picked = q.month ? monthRange(calendar, q.month) : null;
  const month = picked && (!year || (picked.from <= year.to && picked.to >= year.from)) ? picked : null;
  const inYear = and(mine, ...within(date, year));
  const inScope = and(inYear, ...within(date, month));
  const inDates = and(inScope, q.from ? gte(date, q.from) : undefined, q.to ? lte(date, q.to) : undefined);
  return { month: month?.from ?? "", inYear, inScope, inDates };
}

/** The month strip, and the count of records of other years. `live` leaves void records out of the totals. */
export async function yearFigures(table: PgTable, date: PgColumn, total: PgColumn, live: SQL, mine: SQL | undefined, inYear: SQL | undefined, view: ListView) {
  const [days, [{ all }]] = await Promise.all([
    db
      .select({ date: sql<string>`${date}::text`, count: count(), total: sql<string>`coalesce(sum(${total}) filter (where ${live}), 0)` })
      .from(table)
      .where(inYear)
      .groupBy(date),
    db.select({ all: count() }).from(table).where(mine),
  ]);
  const months = monthTotals(days.map((d) => ({ date: d.date, count: d.count, total: Number(d.total) })), view.calendar, view.year === null);
  const inYearCount = days.reduce((s, d) => s + d.count, 0);
  return { months, year: { count: inYearCount, total: months.reduce((s, m) => s + m.total, 0) }, hidden: all - inYearCount };
}

/** Reads the page asked for, or the last one when it is gone: a filter was added, or a record left the list. */
export async function readPage<R>(q: ListQuery, read: (limit: number, offset: number) => PromiseLike<R[]>, countAll: PromiseLike<{ matching: number }[]>) {
  const at = (page: number) => read(q.size, (page - 1) * q.size);
  const [first, [{ matching }]] = await Promise.all([at(q.page), countAll]);
  const page = Math.min(q.page, pageCount(matching, q.size));
  return { rows: page === q.page ? first : await at(page), page, matching };
}

/** "Contains this text", with % and _ as ordinary letters. */
export const likeText = (s: string) => `%${s.replace(/[\\%_]/g, "\\$&")}%`;

/** An amount is found with or without its thousands separators: "5,400" and "5400". */
export function amountContains(column: PgColumn, search: string): SQL | undefined {
  const amount = search.replace(/,/g, "");
  return amount ? sql`${column}::text like ${likeText(amount)}` : undefined;
}

/**
 * Where an invoice or bill stands: past its due date and not settled, it is overdue. Worked out, not stored, so it can't go
 * stale. The badges, the status filter and the totals all use it.
 */
export type PaidState = "void" | "paid" | "overdue" | "partially_paid" | "unpaid";
export const paidStateSql = (status: PgColumn, dueDate: PgColumn, today: string) => sql<PaidState>`case
  when ${status} = 'void' then 'void'
  when ${status} = 'paid' then 'paid'
  when ${status} = 'overdue' or ${dueDate} < ${today}::date then 'overdue'
  when ${status} = 'partially_paid' then 'partially_paid'
  else 'unpaid' end`;
