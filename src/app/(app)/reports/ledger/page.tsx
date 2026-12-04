import { and, asc, eq } from "drizzle-orm";
import { clampToBooksStart, getBooksStart } from "@/lib/ledger/books-start";
import { BooksStartNote } from "../books-start-note";
import { db } from "@/db";
import { accounts } from "@/db/schema";
import { requireTenantSession, can } from "@/lib/session";
import { generalLedger } from "@/lib/ledger/reports";
import { getCashBankAccounts } from "@/lib/ledger/cash-bank-accounts";
import { validateADDate } from "@/lib/calendar";
import { getFiscalRange, getActiveFiscalYear, fiscalYearDefaultRange } from "@/lib/fiscal";
import { LedgerView } from "./ledger-view";
import { BackButton } from "@/components/ui/back-button";
import { PageHeader } from "@/components/ui/page-header";

const asIso = (v: string | string[] | undefined) => (typeof v === "string" && validateADDate(v) ? v : null);

export default async function LedgerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireTenantSession();
  if (!can(session, "chart_of_accounts", "view")) throw new Error("Not permitted");
  const sp = await searchParams;
  const [fiscal, activeFiscalYear] = await Promise.all([getFiscalRange(session.tenantId), getActiveFiscalYear(session.tenantId)]);
  const dflt = fiscalYearDefaultRange(activeFiscalYear, session.calendar);
  let from = asIso(sp.from) ?? dflt.from;
  const to = asIso(sp.to) ?? dflt.to;
  if (from > to) from = to;
  // The books begin on the books start date: a report cannot start before it, and the opening balances are then its opening line.
  const booksStart = (await getBooksStart(session.tenantId)).date;
  const span = clampToBooksStart({ from, to }, booksStart);
  from = span.from;

  const [list, cashBankGroups] = await Promise.all([
    db
      .select({ id: accounts.id, code: accounts.code, name: accounts.name })
      .from(accounts)
      .where(and(eq(accounts.tenantId, session.tenantId), eq(accounts.isActive, true)))
      .orderBy(asc(accounts.code)),
    getCashBankAccounts(session.tenantId),
  ]);
  // A heading counts when it is Cash or Bank itself, or a linked account standing alone; the heading over a linked sub-account (say a wallet) does not.
  const cashBankIds = cashBankGroups.flatMap((g) => [
    ...(g.children.length === 0 || g.code === "1000" || g.code.startsWith("1010") ? [g.id] : []),
    ...g.children.map((c) => c.id),
  ]);

  const accountId = typeof sp.account === "string" && list.some((a) => a.id === sp.account) ? sp.account : null;
  const ledger = accountId
    ? await generalLedger(session.tenantId, accountId, new Date(from + "T00:00:00Z"), new Date(to + "T00:00:00Z"))
    : null;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <BackButton href="/reports" label="Back to Reports" />
        <PageHeader title="Ledger" className="!mb-0" />
      </div>
      <BooksStartNote date={booksStart} calendar={session.calendar} clamped={span.clamped} beforeBooks={span.beforeBooks} />
      <LedgerView
        accounts={list}
        cashBankIds={cashBankIds}
        accountId={accountId}
        from={from}
        to={to}
        fiscal={fiscal}
        ledger={
          ledger && {
            accountId: ledger.account.id,
            accountLabel: `${ledger.account.code} — ${ledger.account.name}`,
            openingBalance: ledger.openingBalance,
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
