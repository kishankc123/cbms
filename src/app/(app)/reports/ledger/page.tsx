import { guardView } from "@/components/page-guard";
import { and, asc, eq } from "drizzle-orm";
import { clampToBooksStart, getBooksStart } from "@/lib/ledger/books-start";
import { BooksStartNote } from "../books-start-note";
import { db } from "@/db";
import { accounts } from "@/db/schema";
import { withAccountGroups } from "@/lib/search-options";
import { requireTenantSession } from "@/lib/session";
import { generalLedger } from "@/lib/ledger/reports";
import { todayIso, validateADDate } from "@/lib/calendar";
import { ledgerRange } from "@/lib/ledger/ledger-range";
import { LEDGER_PAGE } from "@/lib/ledger/ledger-page-size";
import { getFiscalRange, getActiveFiscalYear, fiscalYearDefaultRange } from "@/lib/fiscal";
import { LedgerView } from "./ledger-view";
import { BackButton } from "@/components/ui/back-button";
import { PageHeader } from "@/components/ui/page-header";

const asIso = (v: string | string[] | undefined) => (typeof v === "string" && validateADDate(v) ? v : null);

export default async function LedgerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const denied = await guardView("report:ledger");
  if (denied) return denied;
  const session = await requireTenantSession();
  const sp = await searchParams;
  const [fiscal, activeFiscalYear] = await Promise.all([getFiscalRange(session.tenantId), getActiveFiscalYear(session.tenantId)]);
  const year = "allTime" in activeFiscalYear ? null : { from: activeFiscalYear.startDate, to: activeFiscalYear.endDate };
  const asked = ledgerRange({ from: asIso(sp.from), to: asIso(sp.to) }, year, fiscalYearDefaultRange(activeFiscalYear, session.calendar), session.calendar, todayIso());
  const to = asked.to;
  // The books begin on the books start date: a report cannot start before it, and the opening balances are then its opening line.
  const booksStart = (await getBooksStart(session.tenantId)).date;
  const span = clampToBooksStart(asked, booksStart);
  const from = span.from;

  const list = await db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name, category: accounts.category, subCategory: accounts.subCategory, parentAccountId: accounts.parentAccountId })
    .from(accounts)
    .where(and(eq(accounts.tenantId, session.tenantId), eq(accounts.isActive, true)))
    .orderBy(asc(accounts.code));

  const accountId = typeof sp.account === "string" && list.some((a) => a.id === sp.account) ? sp.account : null;
  const ledger = accountId
    ? await generalLedger(session.tenantId, accountId, new Date(from + "T00:00:00Z"), new Date(to + "T00:00:00Z"), { showReversed: false, limit: LEDGER_PAGE })
    : null;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <BackButton href="/reports" label="Back to Reports" />
        <PageHeader title="Ledger" className="!mb-0" />
      </div>
      <BooksStartNote date={booksStart} calendar={session.calendar} clamped={span.clamped} beforeBooks={span.beforeBooks} />
      <LedgerView
        accounts={withAccountGroups(list).map((a) => ({ id: a.id, code: a.code, name: a.name, group: a.group }))}
        accountId={accountId}
        from={from}
        to={to}
        fiscal={fiscal}
        ledger={
          ledger && {
            accountId: ledger.account.id,
            accountLabel: `${ledger.account.code} — ${ledger.account.name}`,
            openingBalance: ledger.openingBalance,
            totalDebit: ledger.totalDebit,
            totalCredit: ledger.totalCredit,
            closingBalance: ledger.closingBalance,
            count: ledger.count,
            reversedPairs: ledger.reversedPairs,
            lines: ledger.lines.map((l) => ({
              entryId: l.entryId,
              isReversed: l.isReversed,
              reversalOfId: l.reversalOfId,
              entryDate: l.entryDate,
              referenceNumber: l.referenceNumber,
              memo: l.memo,
              description: l.description,
              debit: l.debit,
              credit: l.credit,
              runningBalance: l.runningBalance,
              sourceType: l.sourceType,
              sourceId: l.sourceId,
            })),
          }
        }
      />
    </div>
  );
}
