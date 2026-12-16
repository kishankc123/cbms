import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { accountingPeriods, accounts, bankAccounts, journalEntries, journalLines } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";
import { postJournalEntry } from "@/lib/ledger/post";
import { saveCashCount } from "@/lib/ledger/cash-count";
import { cashHistory, cashWorkspace, reopenCashBackTo, signOffCash, undoReopenedAdjustment } from "./cash-reconcile";

// Reopening a cash reconciliation undoes the short it posted. When that undo can't be posted (a closed month, say), nothing is reopened; and a short
// left behind by an earlier reopen can be undone on its own.

let org: Awaited<ReturnType<typeof createTempOrg>>;
let cashId: string;
let salesId: string;
let bankAccountId: string;
let reconId: string;

const balanceOf = async (accountId: string) => {
  const [r] = await db
    .select({ net: sql<string>`coalesce(sum(${journalLines.debitAmount} - ${journalLines.creditAmount}), 0)` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalLines.accountId, accountId)));
  return Number(r.net);
};
const closeEverything = () => db.insert(accountingPeriods).values({ tenantId: org.tenantId, periodStart: "2000-01-01", periodEnd: "2099-12-31", label: "All (test)", status: "closed" });
const openEverything = () => db.delete(accountingPeriods).where(eq(accountingPeriods.tenantId, org.tenantId));

beforeAll(async () => {
  org = await createTempOrg("ZZ Cash Undo");
  cashId = (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, "1000"))))[0].id;
  salesId = (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, "4000"))))[0].id;
  [{ id: bankAccountId }] = await db.insert(bankAccounts).values({ tenantId: org.tenantId, accountName: "Cash in hand", chartOfAccountsLink: cashId }).returning({ id: bankAccounts.id });
  await postJournalEntry({ tenantId: org.tenantId, entryDate: "2026-10-02", sourceType: "sale", referenceNumber: "S-1", createdBy: org.userId, lines: [{ accountId: cashId, debitAmount: 1000 }, { accountId: salesId, creditAmount: 1000 }] });
  await saveCashCount(org.tenantId, org.userId, { day: "2026-10-02", accountId: cashId, notes: {}, other: 950, remark: "" });
  const w = await cashWorkspace(org.tenantId, bankAccountId, "2026-10-02");
  const r = await signOffCash(org.tenantId, org.userId, { bankAccountId, asOf: "2026-10-02", lineIds: w.lines.map((l) => l.id), useCount: true, adjust: true, note: "" });
  reconId = r.id;
  expect(r.adjustment).toBe(-50);
  expect(await balanceOf(cashId)).toBe(950);
});
afterAll(async () => {
  await org.remove();
});

describe("undoing a cash short", () => {
  it("refuses to reopen, changing nothing, when the short can't be undone", async () => {
    await closeEverything();
    await expect(reopenCashBackTo(org.tenantId, org.userId, reconId, "Found the 50")).rejects.toThrow(/Nothing was reopened.*short.*closed period/);
    const [h] = await cashHistory(org.tenantId, bankAccountId);
    expect(h).toMatchObject({ status: "reconciled", stranded: false });
    expect(await balanceOf(cashId)).toBe(950);
    await openEverything();
  });

  it("offers Undo short on a reopened reconciliation whose short is still in the books, and undoes it", async () => {
    // A short left behind the old way: the reconciliation reopened, its short not reversed.
    await db.execute(sql`update cash_reconciliations set status = 'reopened', reopened_at = now(), reopen_reason = 'old way' where id = ${reconId}`);
    await db.execute(sql`delete from cash_reconciliation_lines where recon_id = ${reconId}`);
    const [h] = await cashHistory(org.tenantId, bankAccountId);
    expect(h).toMatchObject({ status: "reopened", stranded: true, remaining: 50 });

    await closeEverything();
    await expect(undoReopenedAdjustment(org.tenantId, org.userId, reconId)).rejects.toThrow(/closed period/);
    await openEverything();

    expect(await undoReopenedAdjustment(org.tenantId, org.userId, reconId)).toEqual({ amount: -50 });
    expect(await balanceOf(cashId)).toBe(1000);
    const [after] = await cashHistory(org.tenantId, bankAccountId);
    expect(after).toMatchObject({ stranded: false, remaining: 0 });
    await expect(undoReopenedAdjustment(org.tenantId, org.userId, reconId)).rejects.toThrow(/no short left/);
  });

  it("refuses on a reconciliation that is not reopened", async () => {
    const w = await cashWorkspace(org.tenantId, bankAccountId, "2026-10-02");
    const r = await signOffCash(org.tenantId, org.userId, { bankAccountId, asOf: "2026-10-02", lineIds: w.lines.map((l) => l.id), useCount: false, adjust: false, note: "" });
    await expect(undoReopenedAdjustment(org.tenantId, org.userId, r.id)).rejects.toThrow(/not reopened/);
  });
});
