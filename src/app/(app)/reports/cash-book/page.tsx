import { guardView } from "@/components/page-guard";
import { requireTenantSession } from "@/lib/session";
import { clampToBooksStart, getBooksStart } from "@/lib/ledger/books-start";
import { BooksStartNote } from "../books-start-note";
import { cashBook } from "@/lib/ledger/reports";
import { todayIso, validateADDate } from "@/lib/calendar";
import { ledgerRange } from "@/lib/ledger/ledger-range";
import { LEDGER_PAGE } from "@/lib/ledger/ledger-page-size";
import { getFiscalRange, getActiveFiscalYear, fiscalYearDefaultRange } from "@/lib/fiscal";
import { CashBookView } from "./cash-book-view";
import { BackButton } from "@/components/ui/back-button";
import { PageHeader } from "@/components/ui/page-header";

const asIso = (v: string | string[] | undefined) => (typeof v === "string" && validateADDate(v) ? v : null);

export default async function CashBookPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const denied = await guardView("report:cash-book");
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

  const { accountLabels, openingBalance, ...first } = await cashBook(session.tenantId, new Date(from + "T00:00:00Z"), new Date(to + "T00:00:00Z"), { showReversed: false, limit: LEDGER_PAGE });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <BackButton href="/reports" label="Back to Reports" />
        <PageHeader title="Cash Book" className="!mb-0" />
      </div>
      <BooksStartNote date={booksStart} calendar={session.calendar} clamped={span.clamped} beforeBooks={span.beforeBooks} />
      <CashBookView accountLabels={accountLabels} openingBalance={openingBalance} first={first} from={from} to={to} fiscal={fiscal} />
    </div>
  );
}
