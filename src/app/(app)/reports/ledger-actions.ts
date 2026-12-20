"use server";

import { and, eq, like, or } from "drizzle-orm";
import { db } from "@/db";
import { accounts } from "@/db/schema";
import { requireTenantSession, can } from "@/lib/session";
import { reportKey } from "@/lib/permissions";
import { validateADDate } from "@/lib/calendar";
import { clampToBooksStart, getBooksStart } from "@/lib/ledger/books-start";
import { LEDGER_PAGE } from "@/lib/ledger/ledger-page-size";
import { cashBook, generalLedger } from "@/lib/ledger/reports";

export type LedgerQuery = { book: "ledger" | "bank" | "cash"; accountId: string | null; from: string; to: string };

/** More lines of the Ledger, Bank Book or Cash Book: the next page, or every line of the period (for an export). Each needs the permission of its own report. */
export async function getLedgerLines(query: LedgerQuery, opts: { showReversed: boolean; offset: number; all?: boolean }) {
  const session = await requireTenantSession();
  const needs = { ledger: "ledger", bank: "bank-book", cash: "cash-book" }[query.book];
  if (!needs || !can(session, reportKey(needs), "view")) throw new Error("Not permitted");
  if (!validateADDate(query.from) || !validateADDate(query.to)) throw new Error("Choose valid dates");
  const { from } = clampToBooksStart({ from: query.from, to: query.to }, (await getBooksStart(session.tenantId)).date);
  const start = new Date(from + "T00:00:00Z");
  const end = new Date(query.to + "T00:00:00Z");
  const offset = Math.max(0, Math.floor(Number(opts.offset) || 0));
  const page = { showReversed: Boolean(opts.showReversed), ...(opts.all ? {} : { offset, limit: LEDGER_PAGE }) };

  if (query.book === "cash") {
    const { lines, count, totalDebit, totalCredit, closingBalance, reversedPairs } = await cashBook(session.tenantId, start, end, page);
    return { lines, count, totalDebit, totalCredit, closingBalance, reversedPairs };
  }
  if (!query.accountId) throw new Error("Choose an account");
  if (query.book === "bank") {
    const [bank] = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.tenantId, session.tenantId), eq(accounts.id, query.accountId), or(eq(accounts.code, "1010"), like(accounts.code, "1010.%")))).limit(1);
    if (!bank) throw new Error("Not permitted");
  }
  const { lines, count, totalDebit, totalCredit, closingBalance, reversedPairs } = await generalLedger(session.tenantId, query.accountId, start, end, page);
  return { lines, count, totalDebit, totalCredit, closingBalance, reversedPairs };
}
