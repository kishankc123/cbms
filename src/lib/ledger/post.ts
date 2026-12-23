import { revalidatePath } from "next/cache";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { accounts, bankReconciliationMatches, bankReconciliationMatchJournalLines, cashReconciliationLines, cashReconciliations, journalEntries, journalLines, unmatchedLedgerClassifications } from "@/db/schema";
import type { journalSourceTypeEnum } from "@/db/schema/ledger";
import { assertPeriodOpen } from "@/lib/compliance/period-lock";
import { assertFiscalYearOpen, resolveFiscalYearId } from "@/lib/fiscal";
import { assertBankPeriodOpen, assertEntriesNotCashReconciled } from "./reconciliation-guards";
import { assertEntriesVatOpen, assertVatOpenForEntry } from "@/lib/compliance/vat-lock";
import { modeNamesForLines } from "@/lib/payment-modes";
import { assertNotBeforeBooksStart } from "./books-start";
import { tagLines } from "@/lib/projects/tags";

import { todayIso } from "@/lib/calendar";
export class UnbalancedEntryError extends Error {
  constructor(totalDebits: number, totalCredits: number) {
    super(
      `Journal entry is not balanced: debits=${totalDebits.toFixed(2)} credits=${totalCredits.toFixed(2)}`
    );
  }
}

export type PostLineInput = {
  accountId: string;
  debitAmount?: number;
  creditAmount?: number;
  description?: string;
  /** The payment mode of a cash/bank/wallet line, if one was picked. */
  paymentModeId?: string | null;
  /** The project of this line (an income or expense line only). Left out, the line follows the entry's project; null means no project. */
  projectId?: string | null;
};

export type PostJournalEntryInput = {
  tenantId: string;
  /** Calendar date only, "YYYY-MM-DD" — never a Date object, to avoid UTC/local timezone drift. */
  entryDate: string;
  sourceType: (typeof journalSourceTypeEnum.enumValues)[number];
  sourceId?: string;
  referenceNumber?: string;
  memo?: string;
  createdBy: string;
  lines: PostLineInput[];
  /** Only for adding item details to a purchase already counted in a filed VAT return: its VAT and value are kept exactly as filed. */
  vatLockBypass?: boolean;
  /** The project this entry is a cost or revenue of: it goes on the entry's income and expense lines. */
  projectId?: string | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

// A posting changes balances everywhere (chart of accounts, customer/supplier pages, reports, dashboard).
// Refresh every cached page so none keeps showing the old figures. Outside a web request (scripts, tests)
// there is no cache to refresh, and that is fine.
function refreshViews() {
  try {
    revalidatePath("/", "layout");
  } catch {
    /* not in a request */
  }
}

/**
 * The single entry point for writing to the ledger. Every transactional module
 * (sales, purchases, expenses, payments, receipts, bank adjustments, manual entry)
 * must go through this function rather than inserting into journal_entries /
 * journal_lines directly — this is what guarantees debits always equal credits
 * and that every posted fact is tenant-scoped.
 */
/**
 * Every account a posting touches must be an ACTIVE account of the same organization. Account ids often
 * arrive from the browser, so this is checked here, in the one place all postings pass through, rather
 * than trusting each form: it stops a crafted request from posting to another organization's account.
 */
export async function assertAccountsUsable(tenantId: string, accountIds: string[]) {
  const ids = [...new Set(accountIds)];
  const found = await db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name, isActive: accounts.isActive })
    .from(accounts)
    .where(and(eq(accounts.tenantId, tenantId), inArray(accounts.id, ids)));
  if (found.length !== ids.length) throw new Error("A line refers to an account that isn't in this organization's Chart of Accounts");
  const inactive = found.find((a) => !a.isActive);
  if (inactive) throw new Error(`Account ${inactive.code} ${inactive.name} is inactive — reactivate it or choose another account`);
}

export async function postJournalEntry(input: PostJournalEntryInput) {
  const checked = await checkPosting(input);
  const posted = await db.transaction((tx) => insertPosting(tx, input, checked));
  refreshViews();
  return posted;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Everything that can refuse a posting, and what its rows need that has to be looked up. Changes nothing. */
async function checkPosting(input: PostJournalEntryInput, /** Accounts whose lines a correction leaves exactly as they were: a reconciliation over them is not disturbed. */ unmoved?: ReadonlySet<string>) {
  await assertPeriodOpen(input.tenantId, input.entryDate);
  await assertFiscalYearOpen(input.tenantId, input.entryDate);
  // Nothing is dated before the books start. (The opening balances are the books' first entries, and an undo is dated by reverseJournalEntry, not here.)
  if (input.sourceType !== "opening_balance") await assertNotBeforeBooksStart(input.tenantId, input.entryDate);

  if (input.lines.length < 2) {
    throw new Error("A journal entry needs at least two lines");
  }

  const totalDebits = round2(input.lines.reduce((sum, l) => sum + (l.debitAmount ?? 0), 0));
  const totalCredits = round2(input.lines.reduce((sum, l) => sum + (l.creditAmount ?? 0), 0));

  if (totalDebits !== totalCredits) {
    throw new UnbalancedEntryError(totalDebits, totalCredits);
  }
  if (totalDebits === 0) {
    throw new Error("Journal entry total cannot be zero");
  }
  for (const line of input.lines) {
    const d = line.debitAmount ?? 0;
    const c = line.creditAmount ?? 0;
    if (d < 0 || c < 0) throw new Error("Journal line amounts cannot be negative");
    if (d > 0 && c > 0) throw new Error("A journal line cannot have both a debit and a credit");
  }

  await assertAccountsUsable(input.tenantId, input.lines.map((l) => l.accountId));
  await assertBankPeriodOpen(input.tenantId, input.entryDate, input.lines.map((l) => l.accountId).filter((id) => !unmoved?.has(id)));
  if (!input.vatLockBypass) await assertVatOpenForEntry(input.tenantId, input.entryDate, input.sourceType, input.lines.map((l) => l.accountId), "post");
  const modeNames = await modeNamesForLines(input.tenantId, input.lines);
  const projectTags = await tagLines(input.tenantId, input.lines, input.projectId);
  const fiscalYearId = await resolveFiscalYearId(input.tenantId, input.entryDate);

  return { fiscalYearId, modeNames, projectTags };
}

async function insertPosting(tx: Tx, input: PostJournalEntryInput, { fiscalYearId, modeNames, projectTags }: Awaited<ReturnType<typeof checkPosting>>) {
  const [entry] = await tx
    .insert(journalEntries)
    .values({
      tenantId: input.tenantId,
      entryDate: input.entryDate,
      fiscalYearId,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      referenceNumber: input.referenceNumber,
      memo: input.memo,
      createdBy: input.createdBy,
    })
    .returning();

  await tx.insert(journalLines).values(
    input.lines.map((l, i) => ({
      journalEntryId: entry.id,
      accountId: l.accountId,
      debitAmount: (l.debitAmount ?? 0).toFixed(2),
      creditAmount: (l.creditAmount ?? 0).toFixed(2),
      description: l.description,
      paymentModeId: l.paymentModeId || null,
      paymentModeName: l.paymentModeId ? modeNames.get(l.paymentModeId) ?? null : null,
      projectId: projectTags[i],
    }))
  );

  return entry;
}

/** What reconciliations hold of these lines: bank statement matches, cash ticks, and notes on why a line is still unmatched. `held` are the lines reconciled now. */
async function reconciliationLinks(tenantId: string, lineIds: string[]) {
  const [matches, ticks, notes] = await Promise.all([
    db
      .select({ lineId: bankReconciliationMatchJournalLines.journalLineId, undone: bankReconciliationMatches.unmatchedAt })
      .from(bankReconciliationMatchJournalLines)
      .innerJoin(bankReconciliationMatches, eq(bankReconciliationMatches.id, bankReconciliationMatchJournalLines.matchId))
      .where(and(eq(bankReconciliationMatches.tenantId, tenantId), inArray(bankReconciliationMatchJournalLines.journalLineId, lineIds))),
    db
      .select({ lineId: cashReconciliationLines.journalLineId, status: cashReconciliations.status })
      .from(cashReconciliationLines)
      .innerJoin(cashReconciliations, eq(cashReconciliations.id, cashReconciliationLines.reconId))
      .where(and(eq(cashReconciliationLines.tenantId, tenantId), inArray(cashReconciliationLines.journalLineId, lineIds))),
    db.select({ lineId: unmatchedLedgerClassifications.journalLineId }).from(unmatchedLedgerClassifications).where(and(eq(unmatchedLedgerClassifications.tenantId, tenantId), inArray(unmatchedLedgerClassifications.journalLineId, lineIds))),
  ]);
  return {
    all: new Set([...matches, ...ticks, ...notes].map((r) => r.lineId)),
    held: new Set([...matches.filter((m) => !m.undone), ...ticks.filter((t) => t.status === "reconciled")].map((r) => r.lineId)),
  };
}

/** The accounts of an entry whose lines can't change, nor the entry's date: reconciled on this entry, or closed by a reconciliation over its date. */
export async function reconciledAccountsOf(tenantId: string, entryId: string): Promise<string[]> {
  const rows = await db
    .select({ id: journalLines.id, accountId: journalLines.accountId, date: journalEntries.entryDate })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .where(and(eq(journalEntries.id, entryId), eq(journalEntries.tenantId, tenantId)));
  if (rows.length === 0) return [];
  const ids = [...new Set(rows.map((r) => r.accountId))];
  const [{ held }, closed] = await Promise.all([
    reconciliationLinks(tenantId, rows.map((r) => r.id)),
    Promise.all(ids.map((id) => assertBankPeriodOpen(tenantId, rows[0].date, [id]).then(() => false, () => true))),
  ]);
  return ids.filter((id, i) => closed[i] || rows.some((r) => r.accountId === id && held.has(r.id)));
}

/**
 * Replaces a posted entry with a corrected one: the old entry is undone on its own date and the new one posted, all or nothing, so a save that is refused
 * leaves the entry as it was. Refused when the old entry's month or year is closed: a correction never moves an old month's figures to today.
 *
 * A reconciled bank or cash line must come back the same (account, amount and date), and then its reconciliation is carried over to the new entry's line; the
 * entry's other accounts are free to change. The old line and its undo cancel out on the same day, so the reconciled balance does not move.
 */
export async function replaceJournalEntry(originalId: string, input: PostJournalEntryInput) {
  const { tenantId } = input;
  const [original] = await db.select({ entryDate: journalEntries.entryDate }).from(journalEntries).where(and(eq(journalEntries.id, originalId), eq(journalEntries.tenantId, tenantId))).limit(1);
  if (!original) throw new Error("Journal entry not found");
  const before = await db
    .select({ id: journalLines.id, accountId: journalLines.accountId, name: accounts.name, debitAmount: journalLines.debitAmount, creditAmount: journalLines.creditAmount })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(eq(journalLines.journalEntryId, originalId));
  const amounts = (l: { debitAmount?: string | number; creditAmount?: string | number }) => `${Number(l.debitAmount ?? 0).toFixed(2)}|${Number(l.creditAmount ?? 0).toFixed(2)}`;
  const linesOn = (lines: ({ accountId: string } & Parameters<typeof amounts>[0])[], accountId: string) => lines.filter((l) => l.accountId === accountId).map(amounts).sort().join();
  const had = [...new Set(before.map((l) => l.accountId))];
  const unmoved = new Set(original.entryDate === input.entryDate ? had.filter((id) => linesOn(before, id) === linesOn(input.lines, id)) : []);

  const links = await reconciliationLinks(tenantId, before.map((l) => l.id));
  const moved = before.find((l) => links.held.has(l.id) && !unmoved.has(l.accountId));
  if (moved) throw new Error(`${moved.name} has been reconciled on this entry, so its line and the entry's date can't change. The other accounts, the projects and the description still can. To change ${moved.name} too, undo its reconciliation first (Bank Reconciliation).`);

  // Side by side, so a save waits for the slowest check and not for all of them in turn. None of them changes anything.
  const [checked, undoYearId] = await Promise.all([
    checkPosting(input, unmoved),
    resolveFiscalYearId(tenantId, original.entryDate),
    assertPeriodOpen(tenantId, original.entryDate),
    assertBankPeriodOpen(tenantId, original.entryDate, had.filter((id) => !unmoved.has(id)), { skipCash: true }),
    assertVatOpenForEntry(tenantId, original.entryDate, input.sourceType, had, "change"),
  ]);

  const posted = await db.transaction(async (tx) => {
    await insertReversal(tx, { tenantId, journalEntryId: originalId, reversedBy: input.createdBy, reversalDate: original.entryDate, fiscalYearId: undoYearId, memo: `Before editing: ${input.referenceNumber ?? originalId}` });
    const entry = await insertPosting(tx, input, checked);
    const carried = before.filter((l) => links.all.has(l.id) && unmoved.has(l.accountId));
    if (carried.length > 0) {
      const now = await tx.select({ id: journalLines.id, accountId: journalLines.accountId, debitAmount: journalLines.debitAmount, creditAmount: journalLines.creditAmount }).from(journalLines).where(eq(journalLines.journalEntryId, entry.id));
      for (const l of carried) {
        const to = now.splice(now.findIndex((n) => n.accountId === l.accountId && amounts(n) === amounts(l)), 1)[0].id;
        await tx.update(bankReconciliationMatchJournalLines).set({ journalLineId: to }).where(eq(bankReconciliationMatchJournalLines.journalLineId, l.id));
        await tx.update(cashReconciliationLines).set({ journalLineId: to }).where(and(eq(cashReconciliationLines.tenantId, tenantId), eq(cashReconciliationLines.journalLineId, l.id)));
        await tx.update(unmatchedLedgerClassifications).set({ journalLineId: to }).where(and(eq(unmatchedLedgerClassifications.tenantId, tenantId), eq(unmatchedLedgerClassifications.journalLineId, l.id)));
      }
    }
    return entry;
  });
  refreshViews();
  return posted;
}

/**
 * Reverses a posted entry with an equal-and-opposite entry (swap debit/credit on
 * each line) rather than deleting it, preserving the audit trail. This is how
 * every correction to posted data must happen — see spec section 5, "No silent
 * deletion of posted transactions."
 */
/** True when posting to these accounts on this date is allowed: the month and fiscal year are open and no bank account is reconciled over it. */
export async function isDateOpenForPosting(tenantId: string, date: string, accountIds: string[], opts: { skipCash?: boolean } = {}): Promise<boolean> {
  try {
    await assertPeriodOpen(tenantId, date);
    await assertFiscalYearOpen(tenantId, date);
    await assertBankPeriodOpen(tenantId, date, accountIds, opts);
    return true;
  } catch {
    return false;
  }
}

/**
 * The date the undo of an entry carries. The entry's OWN date when that date is still open, so a sale and its undo net out in the same month (an old
 * invoice that is edited or voided today must not take revenue away from today's month). When that month, fiscal year or bank reconciliation is closed,
 * the undo is dated today, as before. A cash account reconciled past that date does not count as closed here: the entry being undone was not ticked (a ticked
 * one cannot be undone), so the entry and its undo net out on the same day and the reconciled balance does not move.
 */
export async function reversalDateFor(tenantId: string, originalDate: string, accountIds: string[]): Promise<string> {
  return (await isDateOpenForPosting(tenantId, originalDate, accountIds, { skipCash: true })) ? originalDate : todayIso();
}

/**
 * Throws when an entry's undo could not be posted now: its VAT period is filed, or the month or fiscal year the undo would be dated in is closed.
 * Changes nothing. It leaves out the cash-reconciliation lock, so a caller that lifts that lock itself (reopening a reconciliation) can check first.
 */
export async function assertCanReverse(tenantId: string, journalEntryId: string, opts: { vatLockBypass?: boolean } = {}): Promise<{ reversalDate: string }> {
  const [before] = await db.select({ entryDate: journalEntries.entryDate, sourceType: journalEntries.sourceType }).from(journalEntries).where(and(eq(journalEntries.id, journalEntryId), eq(journalEntries.tenantId, tenantId))).limit(1);
  if (!before) throw new Error("Journal entry not found");
  const beforeLines = await db.select({ accountId: journalLines.accountId }).from(journalLines).where(eq(journalLines.journalEntryId, journalEntryId));
  if (!opts.vatLockBypass) await assertVatOpenForEntry(tenantId, before.entryDate, before.sourceType, beforeLines.map((l) => l.accountId), "change");
  const reversalDate = await reversalDateFor(tenantId, before.entryDate, beforeLines.map((l) => l.accountId));
  await assertPeriodOpen(tenantId, reversalDate);
  await assertFiscalYearOpen(tenantId, reversalDate);
  return { reversalDate };
}

async function insertReversal(tx: Tx, { tenantId, journalEntryId, reversedBy, reversalDate, fiscalYearId, memo }: { tenantId: string; journalEntryId: string; reversedBy: string; reversalDate: string; fiscalYearId: string | null; memo?: string }) {
  const [original] = await tx
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.id, journalEntryId), eq(journalEntries.tenantId, tenantId)))
    .limit(1);

  if (!original) throw new Error("Journal entry not found");
  // Marked first, and only if it isn't yet, so two people doing this at the same moment can't undo it twice.
  const [marked] = await tx.update(journalEntries).set({ isReversed: true }).where(and(eq(journalEntries.id, original.id), eq(journalEntries.isReversed, false))).returning({ id: journalEntries.id });
  if (!marked) throw new Error("Journal entry is already reversed");

  const originalLines = await tx
    .select()
    .from(journalLines)
    .where(eq(journalLines.journalEntryId, journalEntryId));

  const [reversal] = await tx
    .insert(journalEntries)
    .values({
      tenantId,
      entryDate: reversalDate,
      fiscalYearId,
      sourceType: original.sourceType,
      sourceId: original.sourceId,
      referenceNumber: original.referenceNumber,
      memo: memo ?? `Reversal of entry ${original.id}`,
      createdBy: reversedBy,
      reversalOfId: original.id,
    })
    .returning();

  await tx.insert(journalLines).values(
    originalLines.map((l) => ({
      journalEntryId: reversal.id,
      accountId: l.accountId,
      debitAmount: l.creditAmount,
      creditAmount: l.debitAmount,
      description: l.description ? `Reversal: ${l.description}` : "Reversal",
      paymentModeId: l.paymentModeId,
      paymentModeName: l.paymentModeName,
      // The undo carries the project too, so the project's totals net out with the entry.
      projectId: l.projectId,
    }))
  );

  return reversal;
}

export async function reverseJournalEntry(
  tenantId: string,
  journalEntryId: string,
  reversedBy: string,
  memo?: string,
  opts: { vatLockBypass?: boolean } = {}
) {
  const [exists] = await db.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.id, journalEntryId), eq(journalEntries.tenantId, tenantId))).limit(1);
  if (!exists) throw new Error("Journal entry not found");
  await assertEntriesNotCashReconciled(tenantId, [journalEntryId]);
  const { reversalDate } = await assertCanReverse(tenantId, journalEntryId, opts);
  const fiscalYearId = await resolveFiscalYearId(tenantId, reversalDate);

  const reversed = await db.transaction((tx) => insertReversal(tx, { tenantId, journalEntryId, reversedBy, reversalDate, fiscalYearId, memo }));
  refreshViews();
  return reversed;
}

/**
 * Finds the single most-recent, still-active entry for a given source and
 * reverses it — a no-op if there isn't one. A reversal entry is itself never
 * marked isReversed, so more than one isReversed=false row can share a
 * sourceId (the latest correct repost, plus older reversal entries sitting
 * inert); only the most recent one is ever "currently in force."
 */
export async function reverseLatestEntryForSource(
  tenantId: string,
  sourceType: (typeof journalSourceTypeEnum.enumValues)[number],
  sourceId: string,
  reversedBy: string,
  memo?: string
) {
  const [entry] = await db
    .select()
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.tenantId, tenantId),
        eq(journalEntries.sourceType, sourceType),
        eq(journalEntries.sourceId, sourceId),
        eq(journalEntries.isReversed, false),
        isNull(journalEntries.reversalOfId) // a reversal is never itself reversed
      )
    )
    .orderBy(desc(journalEntries.createdAt))
    .limit(1);

  if (entry) {
    await reverseJournalEntry(tenantId, entry.id, reversedBy, memo);
  }
}

/**
 * Reverses every still-active entry for a given source, regardless of
 * sourceType — used where a single source can accumulate more than one
 * independent posting over time (e.g. an expense's initial accrual plus
 * one or more later settlement payments), unlike the single "latest entry"
 * pattern above which assumes at most one active entry per sourceType.
 */
export async function reverseAllActiveEntriesForSource(
  tenantId: string,
  sourceId: string,
  reversedBy: string,
  memo?: string
) {
  const activeEntries = await db
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.tenantId, tenantId), eq(journalEntries.sourceId, sourceId), eq(journalEntries.isReversed, false), isNull(journalEntries.reversalOfId)));

  // All of them are checked first, so a locked one never leaves the others half reversed.
  await assertEntriesNotCashReconciled(tenantId, activeEntries.map((e) => e.id));
  await assertEntriesVatOpen(tenantId, activeEntries.map((e) => e.id));
  for (const entry of activeEntries) {
    await reverseJournalEntry(tenantId, entry.id, reversedBy, memo);
  }
}
