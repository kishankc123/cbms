"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { accounts, journalEntries, journalLines } from "@/db/schema";
import { requireTenantSession, can } from "@/lib/session";
import { postJournalEntry, reconciledAccountsOf, replaceJournalEntry, reverseJournalEntry } from "@/lib/ledger/post";
import { assertEntryNotReconciled } from "@/lib/ledger/reconciliation-guards";
import { resettleForAccounts } from "@/lib/ledger/party-settlement";
import { assertPeriodOpen } from "@/lib/compliance/period-lock";
import { validateADDate } from "@/lib/calendar";
import { issueVoucher } from "@/lib/ledger/voucher";
import { listJournal, type JournalFilters } from "@/lib/ledger/journal-list";
import { EDIT_REFUSAL, isOwnEntry, REVERSE_REFUSAL } from "@/lib/ledger/journal-rules";
import { logAuditEvent } from "@/lib/audit";
import { exportDateColumns, exportDateHeaders } from "@/lib/calendar";
import { resolveProjectTag } from "@/lib/projects/tags";

export type ManualEntryInput = {
  /** Business date, AD "YYYY-MM-DD" (the picker converts from BS if needed). */
  entryDate: string;
  description: string;
  /** A line may belong to a project, when the organization uses projects: an income or expense line only. */
  lines: { accountId: string; debitAmount: number; creditAmount: number; projectId?: string | null }[];
};

export type ManualEntryResult = { ok: true; voucherNumber: string; entryId: string; entryDate: string } | { ok: false; error: string };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** What a typed entry comes to, or why it can't be posted as it is. */
async function readEntry(tenantId: string, input: ManualEntryInput) {
  const no = (error: string) => ({ ok: false as const, error });
  if (!validateADDate(input.entryDate)) return no("Enter the entry date.");
  const lines = input.lines
    .map((l) => ({ accountId: l.accountId, debitAmount: round2(l.debitAmount || 0), creditAmount: round2(l.creditAmount || 0), projectId: l.projectId || null }))
    .filter((l) => l.accountId && (l.debitAmount > 0 || l.creditAmount > 0));
  if (lines.length < 2) return no("An entry needs at least two lines.");
  if (lines.some((l) => l.debitAmount > 0 && l.creditAmount > 0)) return no("A line can't have both a debit and a credit.");
  const debit = round2(lines.reduce((s, l) => s + l.debitAmount, 0));
  const credit = round2(lines.reduce((s, l) => s + l.creditAmount, 0));
  if (debit !== credit) return no(`Debits (${debit.toFixed(2)}) and credits (${credit.toFixed(2)}) must be equal.`);

  const ids = [...new Set(lines.map((l) => l.accountId))];
  const found = await db.select({ id: accounts.id, isActive: accounts.isActive, name: accounts.name }).from(accounts).where(and(eq(accounts.tenantId, tenantId), inArray(accounts.id, ids)));
  if (found.length !== ids.length) return no("One of the accounts was not found.");
  const inactive = found.find((a) => !a.isActive);
  if (inactive) return no(`Account "${inactive.name}" is inactive.`);
  return { ok: true as const, lines, ids };
}

export async function createManualJournalEntry(input: ManualEntryInput): Promise<ManualEntryResult> {
  const session = await requireTenantSession();
  if (!can(session, "chart_of_accounts", "create")) return { ok: false, error: "Not permitted" };

  // Everything that can be checked up front is, BEFORE a voucher number is issued,
  // so a rejected entry does not use one up.
  const read = await readEntry(session.tenantId, input);
  if (!read.ok) return read;
  const { lines, ids } = read;

  try {
    await assertPeriodOpen(session.tenantId, input.entryDate);
    // Each project is checked (it must be this organization's, open, and project accounting must be on) before a voucher number is used.
    for (const id of new Set(lines.map((l) => l.projectId).filter((p): p is string => Boolean(p)))) await resolveProjectTag(session.tenantId, id);
    const voucherNumber = await issueVoucher(session.tenantId);
    const entry = await postJournalEntry({
      tenantId: session.tenantId,
      entryDate: input.entryDate,
      sourceType: "manual",
      memo: input.description.trim(),
      referenceNumber: voucherNumber,
      createdBy: session.userId,
      lines,
    });
    await resettleForAccounts(session.tenantId, ids);
    revalidatePath("/journal");
    revalidatePath("/dashboard");
    return { ok: true, voucherNumber, entryId: entry.id, entryDate: input.entryDate };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "The entry could not be posted." };
  }
}

const sameLines = (a: { accountId: string; debitAmount: number; creditAmount: number; projectId: string | null }[], b: typeof a) => {
  const key = (l: (typeof a)[number]) => [l.accountId, l.debitAmount.toFixed(2), l.creditAmount.toFixed(2), l.projectId ?? ""].join("|");
  return a.map(key).sort().join() === b.map(key).sort().join();
};

/**
 * Saves the changes to an entry typed in on this screen. Its voucher number stays. A new narration alone is simply written on the entry; a new date, account,
 * amount or project undoes the entry and posts it again as corrected, so the earlier version stays in the books, marked reversed. On a reconciled entry the
 * reconciled line and the date stay; everything else can change (see replaceJournalEntry).
 */
export async function updateManualJournalEntry(entryId: string, input: ManualEntryInput): Promise<ManualEntryResult> {
  const session = await requireTenantSession();
  if (!can(session, "chart_of_accounts", "edit")) return { ok: false, error: "Not permitted" };
  const { tenantId, userId } = session;
  try {
    const [entry] = await db.select().from(journalEntries).where(and(eq(journalEntries.id, entryId), eq(journalEntries.tenantId, tenantId))).limit(1);
    if (!entry) return { ok: false, error: "Journal entry not found." };
    if (!isOwnEntry(entry)) return { ok: false, error: EDIT_REFUSAL };
    if (entry.reversalOfId) return { ok: false, error: "This entry is itself a reversal, so it can't be edited." };
    if (entry.isReversed) return { ok: false, error: "This entry has been reversed or edited since you opened it. Close it and open the list again." };

    const read = await readEntry(tenantId, input);
    if (!read.ok) return read;
    const before = (await db.select().from(journalLines).where(eq(journalLines.journalEntryId, entryId))).map((l) => ({ accountId: l.accountId, debitAmount: Number(l.debitAmount), creditAmount: Number(l.creditAmount), projectId: l.projectId }));
    const memo = input.description.trim();
    const voucherNumber = entry.referenceNumber!;
    const was = { voucher: voucherNumber, date: entry.entryDate, narration: entry.memo ?? "", lines: before };
    const now = { voucher: voucherNumber, date: input.entryDate, narration: memo, lines: read.lines };
    await assertPeriodOpen(tenantId, entry.entryDate);

    let savedId = entryId;
    if (entry.entryDate === input.entryDate && sameLines(before, read.lines)) {
      if (memo === (entry.memo ?? "")) return { ok: true, voucherNumber, entryId, entryDate: entry.entryDate };
      await db.update(journalEntries).set({ memo }).where(and(eq(journalEntries.id, entryId), eq(journalEntries.tenantId, tenantId)));
    } else {
      // A project the entry already had is kept even if it has been closed since; any other must be open.
      const had = new Set(before.map((l) => l.projectId));
      for (const id of new Set(read.lines.map((l) => l.projectId))) if (id && !had.has(id)) await resolveProjectTag(tenantId, id);
      savedId = (await replaceJournalEntry(entryId, { tenantId, entryDate: input.entryDate, sourceType: "manual", memo, referenceNumber: voucherNumber, createdBy: userId, lines: read.lines })).id;
      await resettleForAccounts(tenantId, [...before.map((l) => l.accountId), ...read.ids]);
    }
    await logAuditEvent({ tenantId, userId, action: "update", entityType: "journal_entry", entityId: savedId, before: was, after: now });
    revalidatePath("/journal");
    revalidatePath("/dashboard");
    return { ok: true, voucherNumber, entryId: savedId, entryDate: input.entryDate };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "The changes could not be saved." };
  }
}

/** The accounts of an entry that a reconciliation fixes, so the form can lock their lines. */
export async function reconciledAccountsAction(entryId: string): Promise<string[]> {
  const session = await requireTenantSession();
  if (!can(session, "chart_of_accounts", "edit")) throw new Error("Not permitted");
  return reconciledAccountsOf(session.tenantId, entryId);
}

export async function reverseEntry(formData: FormData) {
  const session = await requireTenantSession();
  if (!can(session, "chart_of_accounts", "void")) throw new Error("Not permitted");
  const journalEntryId = String(formData.get("journalEntryId"));
  const [entry] = await db
    .select({ sourceType: journalEntries.sourceType, sourceId: journalEntries.sourceId, referenceNumber: journalEntries.referenceNumber, reversalOfId: journalEntries.reversalOfId })
    .from(journalEntries)
    .where(and(eq(journalEntries.id, journalEntryId), eq(journalEntries.tenantId, session.tenantId)))
    .limit(1);
  if (!entry) throw new Error("Journal entry not found");
  // Only an entry typed in on this screen is reversed here: reversing any other would leave its document saying one thing and the books another.
  if (!isOwnEntry(entry)) throw new Error(REVERSE_REFUSAL);
  if (entry.reversalOfId) throw new Error("This entry is itself a reversal.");
  await assertEntryNotReconciled(session.tenantId, journalEntryId, "entry");
  const touched = await db.select({ accountId: journalLines.accountId }).from(journalLines).where(eq(journalLines.journalEntryId, journalEntryId));
  await reverseJournalEntry(session.tenantId, journalEntryId, session.userId);
  await resettleForAccounts(session.tenantId, touched.map((l) => l.accountId));
  revalidatePath("/journal");
  revalidatePath("/dashboard");
}

const PAGE = 50;
const EXPORT_MAX = 5000;

/** One page of the Entries list. */
export async function listEntriesAction(input: { filters: JournalFilters; offset?: number }) {
  const session = await requireTenantSession();
  if (!can(session, "chart_of_accounts", "view")) throw new Error("Not permitted");
  return listJournal(session.tenantId, input.filters, { limit: PAGE, offset: Math.max(input.offset ?? 0, 0) });
}

/** The filtered list as spreadsheet rows, one for each debit or credit line, so the columns add up. */
export async function exportEntriesAction(filters: JournalFilters) {
  const session = await requireTenantSession();
  if (!can(session, "chart_of_accounts", "view")) throw new Error("Not permitted");
  const { rows, hasMore } = await listJournal(session.tenantId, filters, { limit: EXPORT_MAX });
  const header = [...exportDateHeaders("BOTH"), "Voucher", "Narration", "Source", "Status", "Account code", "Account", "Line note", "Debit", "Credit", "Entered by"];
  const body = rows.flatMap((r) =>
    r.lines.map((l): (string | number)[] => [...exportDateColumns("BOTH", r.date), r.voucher, r.narration, r.source, r.state, l.code, l.name, l.note, l.debit || "", l.credit || "", r.enteredBy])
  );
  return { rows: [header, ...body], entries: rows.length, cut: hasMore };
}
