import { and, desc, eq, inArray, isNotNull, isNull, ne, notExists, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  bankAccounts,
  bankReconciliationMatches,
  bankReconciliationMatchJournalLines,
  bankReconciliationMatchLines,
  bankReconciliations,
  bankStatementLines,
  journalEntries,
  journalLines,
  unmatchedLedgerClassifications,
} from "@/db/schema";
import { chequeCandidatesForLines } from "@/lib/cheques/reconcile";
import type { ChequeCandidate } from "@/lib/cheques/reconcile-rules";
import { expenseTexts, withExpenseText } from "@/lib/ledger/expense-text";
import { isOwnOpening } from "./assess";
import { suggestCombinations, suggestMatches, type Suggestion } from "./matching";
import { compareLines, lineMatchesSearch, pageOf, reconcileSizeOf, reconcileSortOf, type LineState, type ReconcileView } from "./reconcile-list";

// The bank reconciliation screen, a page of bank lines at a time. Matches are worked out over the whole account (a match is never missed for
// being on another page) but only the page asked for is described in full and sent to the browser.

type Bank = typeof bankAccounts.$inferSelect;

export type StatementLineRow = {
  /** Flagged for review, and the note saying why. */
  flagged: boolean;
  flagNote: string | null;
  id: string;
  transactionDate: string;
  description: string | null;
  reference: string | null;
  amount: number;
  matchStatus: string;
};

/** A ledger entry shown beside a bank line: what it was matched to, or what it could be. */
export type MatchedEntry = { date: string; text: string; amount: number };

export type ReconcileRow = {
  line: StatementLineRow;
  state: LineState;
  matchId: string | null;
  entries: MatchedEntry[];
  suggestion: Suggestion | null;
  /** The entries that add up to the line, when no single one is the same amount. */
  combination: string[];
  /** The cheque shown as the match, and every cheque the line could be. */
  cheque: ChequeCandidate | null;
  cheques: ChequeCandidate[];
};

export type UnmatchedLedgerRow = {
  journalLineId: string;
  journalEntryId: string;
  entryDate: string;
  memo: string | null;
  referenceNumber: string | null;
  description: string | null;
  signedAmount: number;
  classification: string | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

const lineColumns = {
  id: bankStatementLines.id,
  transactionDate: bankStatementLines.transactionDate,
  description: bankStatementLines.description,
  reference: bankStatementLines.reference,
  amount: bankStatementLines.amount,
  matchStatus: bankStatementLines.matchStatus,
  flaggedAt: bankStatementLines.flaggedAt,
  flagNote: bankStatementLines.flagNote,
};
const linesOf = (tenantId: string, bankId: string) => and(eq(bankStatementLines.tenantId, tenantId), eq(bankStatementLines.bankAccountId, bankId));
const toLine = ({ flaggedAt, amount, ...l }: Pick<typeof bankStatementLines.$inferSelect, keyof typeof lineColumns>): StatementLineRow => ({ ...l, amount: Number(amount), flagged: flaggedAt !== null });

export async function unmatchedStatementLines(tenantId: string, bankId: string): Promise<StatementLineRow[]> {
  const rows = await db
    .select(lineColumns)
    .from(bankStatementLines)
    .where(and(linesOf(tenantId, bankId), eq(bankStatementLines.matchStatus, "unmatched")))
    .orderBy(desc(bankStatementLines.transactionDate));
  return rows.map(toLine);
}

async function matchedStatementLines(tenantId: string, bankId: string, flaggedOnly: boolean): Promise<StatementLineRow[]> {
  const rows = await db
    .select(lineColumns)
    .from(bankStatementLines)
    .where(and(linesOf(tenantId, bankId), ne(bankStatementLines.matchStatus, "unmatched"), flaggedOnly ? isNotNull(bankStatementLines.flaggedAt) : undefined));
  return rows.map(toLine);
}

// Leaves out both a voided entry (isReversed) and the entry that reversed it (reversalOfId): a corrected-away transaction has nothing
// left to reconcile, on either side of the correction. The account's own opening balance is left out too: it is on both sides already.
async function unmatchedEntries(tenantId: string, bank: Bank) {
  const rows = await db
    .select({
      journalLineId: journalLines.id,
      journalEntryId: journalEntries.id,
      date: journalEntries.entryDate,
      memo: journalEntries.memo,
      sourceType: journalEntries.sourceType,
      sourceId: journalEntries.sourceId,
      reference: journalEntries.referenceNumber,
      description: journalLines.description,
      debit: journalLines.debitAmount,
      credit: journalLines.creditAmount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .where(
      and(
        eq(journalEntries.tenantId, tenantId),
        eq(journalLines.accountId, bank.chartOfAccountsLink),
        eq(journalEntries.isReversed, false),
        isNull(journalEntries.reversalOfId),
        notExists(
          db
            .select({ one: sql`1` })
            .from(bankReconciliationMatchJournalLines)
            .innerJoin(bankReconciliationMatches, eq(bankReconciliationMatches.id, bankReconciliationMatchJournalLines.matchId))
            .where(and(eq(bankReconciliationMatchJournalLines.journalLineId, journalLines.id), eq(bankReconciliationMatches.tenantId, tenantId), isNull(bankReconciliationMatches.unmatchedAt)))
        )
      )
    )
    .orderBy(desc(journalEntries.entryDate));
  return rows.filter((r) => !isOwnOpening(r, bank.id)).map(({ debit, credit, ...r }) => ({ ...r, amount: round2(Number(debit) - Number(credit)) }));
}
type Entry = Awaited<ReturnType<typeof unmatchedEntries>>[number];

const sourceOf = (e: { journalEntryId: string; sourceType: string; sourceId: string | null }) => ({ entryId: e.journalEntryId, sourceType: e.sourceType, sourceId: e.sourceId });

/** Everything in the books for this bank that no bank line has been matched to, with why where someone has said so. */
export async function unmatchedLedgerRows(tenantId: string, bank: Bank): Promise<UnmatchedLedgerRow[]> {
  const [entries, reasons] = await Promise.all([
    unmatchedEntries(tenantId, bank),
    db
      .select()
      .from(unmatchedLedgerClassifications)
      .where(and(eq(unmatchedLedgerClassifications.tenantId, tenantId), eq(unmatchedLedgerClassifications.bankAccountId, bank.id))),
  ]);
  const reasonOf = new Map(reasons.map((c) => [c.journalLineId, c.classification]));
  // An expense (or the payment of one) is shown with what it was for, not only its number.
  const spent = await expenseTexts(tenantId, entries.map(sourceOf));
  return entries.map((e) => ({
    journalLineId: e.journalLineId,
    journalEntryId: e.journalEntryId,
    entryDate: e.date,
    memo: withExpenseText(e.memo, spent.get(e.journalEntryId)),
    referenceNumber: e.reference,
    description: e.description,
    signedAmount: e.amount,
    classification: reasonOf.get(e.journalLineId) ?? null,
  }));
}

/** The opening balance both sides start from, or null when there is none or the entry in the books is not the figure on the account. */
export async function agreedOpeningBalance(tenantId: string, bank: Bank): Promise<number | null> {
  const [books] = await db
    .select({ net: sql<string>`coalesce(sum(${journalLines.debitAmount} - ${journalLines.creditAmount}), 0)` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .where(
      and(
        eq(journalEntries.tenantId, tenantId),
        eq(journalLines.accountId, bank.chartOfAccountsLink),
        eq(journalEntries.sourceType, "opening_balance"),
        eq(journalEntries.sourceId, bank.id),
        eq(journalEntries.isReversed, false),
        isNull(journalEntries.reversalOfId)
      )
    );
  const opening = round2(Number(bank.openingBalance));
  return opening !== 0 && round2(Number(books.net)) === opening ? opening : null;
}

const toMatch = (l: StatementLineRow) => ({ id: l.id, date: l.transactionDate, amount: l.amount, description: l.description ?? "", reference: l.reference ?? "" });

/** The single-entry suggestions for every unmatched line, for confirming the exact ones together. */
export async function accountSuggestions(tenantId: string, bank: Bank): Promise<Map<string, Suggestion>> {
  const [lines, entries] = await Promise.all([unmatchedStatementLines(tenantId, bank.id), unmatchedEntries(tenantId, bank)]);
  return suggestMatches(lines.map(toMatch), entries);
}

/** What each of these matched lines was matched to, keyed by line. */
async function confirmedMatches(tenantId: string, lineIds: string[]) {
  if (lineIds.length === 0) return { matchOf: new Map<string, string>(), matchedTo: [] };
  const links = await db
    .select({ lineId: bankReconciliationMatchLines.statementLineId, matchId: bankReconciliationMatchLines.matchId })
    .from(bankReconciliationMatchLines)
    .where(inArray(bankReconciliationMatchLines.statementLineId, lineIds));
  const matchOf = new Map(links.map((r) => [r.lineId, r.matchId]));
  if (links.length === 0) return { matchOf, matchedTo: [] };
  const rows = await db
    .select({
      matchId: bankReconciliationMatchJournalLines.matchId,
      date: journalEntries.entryDate,
      memo: journalEntries.memo,
      journalEntryId: journalEntries.id,
      sourceType: journalEntries.sourceType,
      sourceId: journalEntries.sourceId,
      description: journalLines.description,
      reference: journalEntries.referenceNumber,
      debit: journalLines.debitAmount,
      credit: journalLines.creditAmount,
    })
    .from(bankReconciliationMatchJournalLines)
    .innerJoin(journalLines, eq(journalLines.id, bankReconciliationMatchJournalLines.journalLineId))
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .where(and(eq(journalEntries.tenantId, tenantId), inArray(bankReconciliationMatchJournalLines.matchId, [...new Set(matchOf.values())])));
  return { matchOf, matchedTo: rows.map(({ debit, credit, ...r }) => ({ ...r, amount: round2(Number(debit) - Number(credit)) })) };
}

export async function loadReconciliationPage(tenantId: string, bank: Bank, asked: ReconcileView) {
  const view: ReconcileView = { ...asked, sort: reconcileSortOf(asked.sort), size: reconcileSizeOf(asked.size), q: String(asked.q ?? "").slice(0, 100) };
  const [[totals], [ledger], history, unmatched, done, entries] = await Promise.all([
    db
      .select({ sum: sql<string>`coalesce(sum(${bankStatementLines.amount}), 0)`, count: sql<number>`count(*)::int`, flagged: sql<number>`count(${bankStatementLines.flaggedAt})::int` })
      .from(bankStatementLines)
      .where(linesOf(tenantId, bank.id)),
    // The balance counts every posting, reversed entries and their reversals included: those cancel out, so leaving one side out would
    // leave a phantom balance behind. The opening balance is posted to the ledger, so it is already in here.
    db
      .select({ balance: sql<string>`coalesce(sum(${journalLines.debitAmount} - ${journalLines.creditAmount}), 0)` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
      .where(and(eq(journalEntries.tenantId, tenantId), eq(journalLines.accountId, bank.chartOfAccountsLink))),
    db
      .select()
      .from(bankReconciliations)
      .where(and(eq(bankReconciliations.tenantId, tenantId), eq(bankReconciliations.bankAccountId, bank.id)))
      .orderBy(desc(bankReconciliations.createdAt)),
    unmatchedStatementLines(tenantId, bank.id),
    view.tab === "todo" ? [] : matchedStatementLines(tenantId, bank.id, view.tab === "flagged"),
    unmatchedEntries(tenantId, bank),
  ]);

  const waiting = unmatched.map(toMatch);
  const cheques = await chequeCandidatesForLines(tenantId, bank.chartOfAccountsLink, waiting);
  const suggestions = suggestMatches(waiting, entries);
  const combinations = suggestCombinations(waiting, entries, suggestions);
  // A ledger entry or a combination of entries wins; otherwise a cheque that has not cleared in the books yet.
  const chequeFor = (id: string) => (suggestions.has(id) || combinations.has(id) ? null : (cheques[id]?.[0] ?? null));
  const stateOf = (l: StatementLineRow): LineState => {
    if (l.matchStatus !== "unmatched") return "matched";
    const best = suggestions.get(l.id) ?? chequeFor(l.id);
    if (best) return best.tier === "exact" ? "exact" : "likely";
    return combinations.has(l.id) ? "likely" : "none";
  };

  const lockedThrough = history.filter((h) => h.status === "reconciled").reduce((m, h) => (h.periodEnd > m ? h.periodEnd : m), "");
  const counts = { all: unmatched.length, exact: 0, likely: 0, none: 0 };
  let exactToConfirm = 0;
  for (const l of unmatched) {
    const state = stateOf(l);
    if (state !== "matched") counts[state]++;
    if (suggestions.get(l.id)?.tier === "exact" && l.transactionDate > lockedThrough) exactToConfirm++;
  }

  const inTab = view.tab === "todo" ? unmatched : view.tab === "matched" ? done : view.tab === "flagged" ? [...unmatched.filter((l) => l.flagged), ...done] : [...unmatched, ...done];
  const found = inTab
    .filter((l) => (view.tab !== "todo" || view.kind === "all" || stateOf(l) === view.kind) && lineMatchesSearch(l, view.q))
    .sort(compareLines(view.sort));
  const { rows: shown, page } = pageOf(found, view.page, view.size);

  // Only what is on this page is described in full.
  const { matchOf, matchedTo } = await confirmedMatches(tenantId, shown.filter((l) => l.matchStatus !== "unmatched").map((l) => l.id));
  const entryOf = new Map(entries.map((e) => [e.journalLineId, e]));
  const offered = (id: string): Entry[] => [suggestions.get(id)?.journalLineId, ...(combinations.get(id) ?? [])].flatMap((x) => (x ? [entryOf.get(x)!] : []));
  const spent = await expenseTexts(tenantId, [...matchedTo, ...shown.flatMap((l) => offered(l.id))].map(sourceOf));
  const describe = (e: Pick<Entry, "date" | "memo" | "description" | "reference" | "journalEntryId" | "amount">): MatchedEntry => ({
    date: e.date,
    text: withExpenseText(e.memo || e.description || e.reference || "Ledger entry", spent.get(e.journalEntryId)),
    amount: e.amount,
  });

  const rows: ReconcileRow[] = shown.map((line) => {
    const matchId = matchOf.get(line.id) ?? null;
    const state = stateOf(line);
    return {
      line,
      state,
      matchId,
      entries: (state === "matched" ? matchedTo.filter((e) => e.matchId === matchId) : offered(line.id)).map(describe),
      suggestion: suggestions.get(line.id) ?? null,
      combination: combinations.get(line.id) ?? [],
      cheque: chequeFor(line.id),
      cheques: cheques[line.id] ?? [],
    };
  });

  const statementBalance = round2(Number(bank.openingBalance) + Number(totals.sum));
  const ledgerBalance = round2(Number(ledger.balance));
  return {
    chartAccountId: bank.chartOfAccountsLink,
    statementBalance,
    ledgerBalance,
    difference: round2(statementBalance - ledgerBalance),
    lineCount: totals.count,
    flaggedCount: totals.flagged,
    counts,
    /** Exact matches to an entry in the books that "OK all" would confirm. */
    exactToConfirm,
    lockedThrough,
    history,
    rows,
    total: found.length,
    page,
  };
}
export type ReconciliationPage = Awaited<ReturnType<typeof loadReconciliationPage>>;
