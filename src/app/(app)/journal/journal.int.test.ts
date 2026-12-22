import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import { db } from "@/db";
import { accounts, accountingPeriods, auditLog, bankAccounts, bankReconciliationMatches, bankReconciliationMatchJournalLines, bankReconciliations, cashReconciliationLines, cashReconciliations, journalEntries, journalLines } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";
import { postJournalEntry } from "@/lib/ledger/post";
import { getJournalEntry, listJournal } from "@/lib/ledger/journal-list";

// The Entries list shows what was typed in on the Journal Entries screen, and only those entries can be reversed there: reversing a sale's or a payment's
// entry would leave the document and the books saying different things.

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

let org: Awaited<ReturnType<typeof createTempOrg>>;
let other: Awaited<ReturnType<typeof createTempOrg>>;
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "owner", permissions: {}, calendar: "AD" }),
  can: () => true,
}));
const { createManualJournalEntry, updateManualJournalEntry, reconciledAccountsAction, reverseEntry, exportEntriesAction } = await import("./actions");

let cashId: string;
let salesId: string;
let ownId: string;
let saleId: string;
let systemId: string;

const acct = async (code: string) => (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, code))))[0].id;
const form = (id: string) => {
  const f = new FormData();
  f.append("journalEntryId", id);
  return f;
};
const post = (sourceType: "sale" | "manual", memo: string, amount: number, extra: { sourceId?: string; referenceNumber?: string } = {}) =>
  postJournalEntry({ tenantId: org.tenantId, entryDate: "2026-09-10", sourceType, memo, createdBy: org.userId, ...extra, lines: [{ accountId: cashId, debitAmount: amount }, { accountId: salesId, creditAmount: amount }] });

beforeAll(async () => {
  org = await createTempOrg("ZZ Journal List");
  other = await createTempOrg("ZZ Journal List Other");
  cashId = await acct("1000");
  salesId = await acct("4000");
  const mine = await createManualJournalEntry({ entryDate: "2026-09-10", description: "Director paid electricity", lines: [{ accountId: cashId, debitAmount: 4500, creditAmount: 0 }, { accountId: salesId, debitAmount: 0, creditAmount: 4500 }] });
  if (!mine.ok) throw new Error(mine.error);
  ownId = mine.entryId;
  saleId = (await post("sale", "A sale", 700, { sourceId: randomUUID(), referenceNumber: "INV-1" })).id;
  systemId = (await post("manual", "Cash short found at count", 20, { sourceId: randomUUID(), referenceNumber: "CASH-SHORT" })).id;
});
afterAll(async () => {
  await org.remove();
  await other.remove();
});

describe("the journal entries list", () => {
  it("shows only the entries typed in on this screen to begin with, and everything under All sources", async () => {
    const mine = (await listJournal(org.tenantId, {}, { limit: 50 })).rows;
    expect(mine.map((r) => r.id)).toEqual([ownId]);
    expect(mine[0]).toMatchObject({ source: "Manual", own: true, state: "posted", amount: 4500, narration: "Director paid electricity" });
    expect(mine[0].lines).toHaveLength(2);
    expect(mine[0].enteredBy).not.toBe("");
    const all = (await listJournal(org.tenantId, { source: "all" }, { limit: 50 })).rows;
    expect(all.map((r) => r.id).sort()).toEqual([ownId, saleId, systemId].sort());
    expect(all.find((r) => r.id === systemId)).toMatchObject({ source: "Automatic", own: false });
    expect((await listJournal(org.tenantId, { source: "sale" }, { limit: 50 })).rows.map((r) => r.id)).toEqual([saleId]);
  });

  it("finds entries by narration, voucher, amount, account and dates, a page at a time", async () => {
    const ids = async (f: Parameters<typeof listJournal>[1]) => (await listJournal(org.tenantId, { source: "all", ...f }, { limit: 50 })).rows.map((r) => r.id);
    expect(await ids({ q: "electric" })).toEqual([ownId]);
    expect(await ids({ q: "INV-1" })).toEqual([saleId]);
    expect(await ids({ q: "4,500" })).toEqual([ownId]);
    expect(await ids({ q: "%" })).toEqual([]);
    expect(await ids({ accountId: cashId })).toHaveLength(3);
    expect(await ids({ from: "2026-10-01" })).toEqual([]);
    const first = await listJournal(org.tenantId, { source: "all" }, { limit: 2 });
    expect([first.rows.length, first.hasMore]).toEqual([2, true]);
    expect((await listJournal(org.tenantId, { source: "all" }, { limit: 2, offset: 2 })).hasMore).toBe(false);
  });

  it("reads one voucher, and never another organization's", async () => {
    expect((await getJournalEntry(org.tenantId, ownId))?.amount).toBe(4500);
    expect(await getJournalEntry(other.tenantId, ownId)).toBeNull();
    expect(await getJournalEntry(org.tenantId, "not-an-id")).toBeNull();
  });

  it("exports one row for each line, with the debits and credits as numbers", async () => {
    const out = await exportEntriesAction({ source: "manual" });
    expect(out.entries).toBe(1);
    expect(out.rows).toHaveLength(3);
    expect(out.rows.slice(1).map((r) => r[r.length - 3]).filter(Boolean)).toEqual([4500]);
  });
});

describe("reversing from the journal", () => {
  it("is refused for an entry another record made, which stays as it was", async () => {
    for (const id of [saleId, systemId]) {
      await expect(reverseEntry(form(id))).rejects.toThrow(/made by another record/);
      expect((await db.select().from(journalEntries).where(eq(journalEntries.id, id)))[0].isReversed).toBe(false);
    }
  });

  it("works for an entry typed in here, and the reversal can't be reversed again", async () => {
    await reverseEntry(form(ownId));
    const rows = (await listJournal(org.tenantId, {}, { limit: 50 })).rows;
    expect(rows.map((r) => r.state).sort()).toEqual(["reversal", "reversed"]);
    await expect(reverseEntry(form(rows.find((r) => r.state === "reversal")!.id))).rejects.toThrow(/itself a reversal/);
    await expect(reverseEntry(form(ownId))).rejects.toThrow(/already reversed/);
  });
});

describe("editing an entry typed in here", () => {
  const input = (amount: number, over: { entryDate?: string; description?: string; creditTo?: string } = {}) => ({
    entryDate: over.entryDate ?? "2026-09-12",
    description: over.description ?? "Write off",
    lines: [{ accountId: cashId, debitAmount: amount, creditAmount: 0 }, { accountId: over.creditTo ?? salesId, debitAmount: 0, creditAmount: amount }],
  });
  const make = async () => {
    const r = await createManualJournalEntry(input(100));
    if (!r.ok) throw new Error(r.error);
    return r;
  };
  const cash = async () => (await db.select().from(journalLines).where(eq(journalLines.accountId, cashId))).reduce((s, l) => s + Number(l.debitAmount) - Number(l.creditAmount), 0);
  const versions = (voucher: string) => db.select().from(journalEntries).where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalEntries.referenceNumber, voucher)));

  it("posts the corrected entry under the same voucher number and lists it once", async () => {
    const before = await cash();
    const made = await make();
    const saved = await updateManualJournalEntry(made.entryId, input(250, { entryDate: "2026-09-14", description: "Write off, corrected" }));
    expect(saved).toMatchObject({ ok: true, voucherNumber: made.voucherNumber });
    expect(await cash()).toBeCloseTo(before + 250, 2);
    const all = await versions(made.voucherNumber);
    expect(all).toHaveLength(3);
    expect(all.find((e) => e.reversalOfId)?.entryDate).toBe("2026-09-12");
    const listed = (await listJournal(org.tenantId, { q: made.voucherNumber }, { limit: 50 })).rows;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ date: "2026-09-14", amount: 250, narration: "Write off, corrected", state: "posted", edited: true });
    expect((await listJournal(org.tenantId, { q: made.voucherNumber, status: "reversed" }, { limit: 50 })).rows.map((r) => r.id)).toEqual([made.entryId]);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.tenantId, org.tenantId), eq(auditLog.entityId, listed[0].id)))).toHaveLength(1);

    // The version that was replaced can't be edited again; the current one can, and can then be reversed.
    expect(await updateManualJournalEntry(made.entryId, input(1))).toMatchObject({ ok: false, error: expect.stringMatching(/reversed or edited since/) });
    const again = await updateManualJournalEntry(listed[0].id, input(300));
    if (!again.ok) throw new Error(again.error);
    await reverseEntry(form(again.entryId));
    expect(await cash()).toBeCloseTo(before, 2);
    expect((await listJournal(org.tenantId, { q: made.voucherNumber }, { limit: 50 })).rows.map((r) => r.state).sort()).toEqual(["reversal", "reversed"]);
  });

  it("writes a new narration on the entry itself, with nothing reversed", async () => {
    const made = await make();
    expect(await updateManualJournalEntry(made.entryId, input(100, { description: "Better words" }))).toMatchObject({ ok: true, entryId: made.entryId });
    expect(await versions(made.voucherNumber)).toMatchObject([{ memo: "Better words", isReversed: false }]);
  });

  it("moves the other account of a reconciled entry, and keeps the reconciled line reconciled", async () => {
    const other = await acct("4100");
    const lineOf = async (entryId: string) => (await db.select().from(journalLines).where(and(eq(journalLines.journalEntryId, entryId), eq(journalLines.accountId, cashId))))[0].id;
    const [bank] = await db.insert(bankAccounts).values({ tenantId: org.tenantId, accountName: "Cash", chartOfAccountsLink: cashId }).returning();
    const made = await make();
    expect(await reconciledAccountsAction(made.entryId)).toEqual([]);

    // Matched to a statement, in a bank period signed off, and ticked in a cash reconciliation that runs past its date.
    const [match] = await db.insert(bankReconciliationMatches).values({ tenantId: org.tenantId, bankAccountId: bank.id, matchType: "manual", createdBy: org.userId }).returning();
    await db.insert(bankReconciliationMatchJournalLines).values({ matchId: match.id, journalLineId: await lineOf(made.entryId), amountApplied: "100" });
    const [signedOff] = await db.insert(bankReconciliations).values({ tenantId: org.tenantId, bankAccountId: bank.id, periodStart: "2026-09-01", periodEnd: "2026-09-30", statementBalance: "0", ledgerBalance: "0", status: "reconciled" }).returning();
    const [count] = await db.insert(cashReconciliations).values({ tenantId: org.tenantId, bankAccountId: bank.id, accountId: cashId, asOfDate: "2026-09-20", throughDate: "2026-09-20", opening: "0", closing: "100" }).returning();
    await db.insert(cashReconciliationLines).values({ tenantId: org.tenantId, reconId: count.id, journalLineId: await lineOf(made.entryId) });
    const before = await cash();
    expect(await reconciledAccountsAction(made.entryId)).toEqual([cashId]);

    for (const change of [input(120), input(100, { entryDate: "2026-09-13" })]) expect(await updateManualJournalEntry(made.entryId, change)).toMatchObject({ ok: false, error: expect.stringMatching(/reconciled on this entry/) });
    expect(await versions(made.voucherNumber)).toHaveLength(1);

    const saved = await updateManualJournalEntry(made.entryId, input(100, { creditTo: other }));
    if (!saved.ok) throw new Error(saved.error);
    expect(await cash()).toBeCloseTo(before, 2);
    expect((await getJournalEntry(org.tenantId, saved.entryId))?.lines.map((l) => l.accountId).sort()).toEqual([cashId, other].sort());
    const line = await lineOf(saved.entryId);
    expect((await db.select().from(bankReconciliationMatchJournalLines).where(eq(bankReconciliationMatchJournalLines.matchId, match.id))).map((r) => r.journalLineId)).toEqual([line]);
    expect((await db.select().from(cashReconciliationLines).where(eq(cashReconciliationLines.reconId, count.id))).map((r) => r.journalLineId)).toEqual([line]);
    await expect(reverseEntry(form(saved.entryId))).rejects.toThrow(/matched to a bank statement/);

    await db.delete(cashReconciliations).where(eq(cashReconciliations.id, count.id));
    await db.delete(bankReconciliations).where(eq(bankReconciliations.id, signedOff.id));
    await db.delete(bankReconciliationMatches).where(eq(bankReconciliationMatches.id, match.id));
    await db.delete(bankAccounts).where(eq(bankAccounts.id, bank.id));
  });

  it("leaves the entry as it was when the change is refused", async () => {
    const made = await make();
    const unchanged = async () => expect(await versions(made.voucherNumber)).toMatchObject([{ id: made.entryId, isReversed: false }]);
    expect(await updateManualJournalEntry(made.entryId, { ...input(100), lines: [{ accountId: cashId, debitAmount: 5, creditAmount: 0 }, { accountId: salesId, debitAmount: 0, creditAmount: 6 }] })).toMatchObject({ ok: false });
    await unchanged();
    for (const id of [saleId, systemId]) expect(await updateManualJournalEntry(id, input(1))).toMatchObject({ ok: false, error: expect.stringMatching(/made by another record/) });
    // To a closed month, then out of one.
    await db.insert(accountingPeriods).values({ tenantId: org.tenantId, label: "October", periodStart: "2026-10-01", periodEnd: "2026-10-31", status: "closed" });
    expect(await updateManualJournalEntry(made.entryId, input(100, { entryDate: "2026-10-05" }))).toMatchObject({ ok: false, error: expect.stringMatching(/closed period/) });
    await unchanged();
    await db.insert(accountingPeriods).values({ tenantId: org.tenantId, label: "September", periodStart: "2026-09-01", periodEnd: "2026-09-30", status: "closed" });
    expect(await updateManualJournalEntry(made.entryId, input(100, { entryDate: "2026-11-05" }))).toMatchObject({ ok: false, error: expect.stringMatching(/closed period/) });
    await unchanged();
  });
});
