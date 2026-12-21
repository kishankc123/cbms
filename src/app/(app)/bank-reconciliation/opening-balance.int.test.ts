import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, bankAccounts, bankStatementLines, journalEntries, journalLines, tenants } from "@/db/schema";
import { DEFAULT_RECONCILE_VIEW } from "@/lib/banking/reconcile-list";
import { postJournalEntry } from "@/lib/ledger/post";
import { createTempOrg } from "@/test/temp-org";

// A bank account's own opening balance is in the statement balance and in the books from the start, so it is never "not yet matched".

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

let org: Awaited<ReturnType<typeof createTempOrg>>;
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "owner", permissions: {}, calendar: "AD" }),
  can: () => true,
}));
const A = await import("./actions");

let bank: typeof bankAccounts.$inferSelect;
let saleLineId: string;

beforeAll(async () => {
  org = await createTempOrg("ZZ Bank Opening");
  await db.update(tenants).set({ openingBalanceDate: "2026-07-17" }).where(eq(tenants.id, org.tenantId));
  await A.createBankAccount({ bankName: "B", accountName: "With opening", accountNumber: "", branch: "", currency: "NPR", chartOfAccountsLink: "", openingBalance: 6000 });
  [bank] = await db.select().from(bankAccounts).where(eq(bankAccounts.tenantId, org.tenantId));
  const [sales] = await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, "4000")));
  const entry = await postJournalEntry({ tenantId: org.tenantId, entryDate: "2026-08-10", sourceType: "manual", createdBy: org.userId, lines: [{ accountId: bank.chartOfAccountsLink, debitAmount: 500 }, { accountId: sales.id, creditAmount: 500 }] });
  saleLineId = (await db.select().from(journalLines).where(and(eq(journalLines.journalEntryId, entry.id), eq(journalLines.accountId, bank.chartOfAccountsLink))))[0].id;
  await A.confirmStatementImport({
    bankAccountId: bank.id,
    fileName: "s.csv",
    // the second line is the same amount as the opening balance, on the same day: it must not be offered the opening entry
    base64: Buffer.from("Date,Description,Amount\n2026-08-10,Sale,500\n2026-07-17,Deposit,6000").toString("base64"),
    mapping: { date: "Date", description: "Description", amount: "Amount" },
    saveAsTemplateName: "",
  });
});
afterAll(async () => {
  await org.remove();
});

describe("a bank account with an opening balance", () => {
  it("explains the whole difference, without the opening balance on either list", async () => {
    const page = await A.getReconciliationPage(bank.id, DEFAULT_RECONCILE_VIEW);
    expect([page.statementBalance, page.ledgerBalance, page.difference]).toEqual([12500, 6500, 6000]);
    expect(page.rows.find((r) => r.line.description === "Deposit")).toMatchObject({ state: "none", suggestion: null });
    const lists = await A.getDifferenceLists(bank.id);
    expect(lists.unmatchedLedger.map((l) => l.journalLineId)).toEqual([saleLineId]);
    expect((await A.getUnmatchedLedger(bank.id)).map((l) => l.journalLineId)).toEqual([saleLineId]);
    const sum = lists.unmatchedBank.reduce((s, l) => s + l.amount, 0) - lists.unmatchedLedger.reduce((s, l) => s + l.signedAmount, 0);
    expect(sum).toBeCloseTo(page.difference, 2);
    expect(lists.openingBalance).toBe(6000);
  });

  it("still stops the sign-off when the entry in the books is not the opening balance on the account", async () => {
    const [deposit] = await db.select().from(bankStatementLines).where(and(eq(bankStatementLines.bankAccountId, bank.id), eq(bankStatementLines.description, "Deposit")));
    await db.delete(bankStatementLines).where(eq(bankStatementLines.id, deposit.id));
    const [sale] = await db.select().from(bankStatementLines).where(eq(bankStatementLines.bankAccountId, bank.id));
    await A.confirmMatch({ bankAccountId: bank.id, statementLineIds: [sale.id], journalLineIds: [saleLineId], matchType: "manual" });

    await db.update(bankAccounts).set({ openingBalance: "7000" }).where(eq(bankAccounts.id, bank.id));
    expect((await A.previewReconciliation({ bankAccountId: bank.id, periodEnd: "2026-08-31" })).blockers.join(" ")).toMatch(/don't reconcile/);
    expect((await A.getDifferenceLists(bank.id)).openingBalance).toBeNull();
    await db.update(bankAccounts).set({ openingBalance: "6000" }).where(eq(bankAccounts.id, bank.id));
  });

  it("can be marked reconciled once every bank line is matched", async () => {
    expect((await A.previewReconciliation({ bankAccountId: bank.id, periodEnd: "2026-08-31" })).blockers).toEqual([]);
    await A.markReconciled({ bankAccountId: bank.id, periodEnd: "2026-08-31" });
    expect((await A.getReconciliationPage(bank.id, DEFAULT_RECONCILE_VIEW)).lockedThrough).toBe("2026-08-31");
    // nothing was posted or changed to get there
    expect(await db.select().from(journalEntries).where(eq(journalEntries.tenantId, org.tenantId))).toHaveLength(2);
  });
});
