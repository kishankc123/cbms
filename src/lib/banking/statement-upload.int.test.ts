import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, bankAccounts, bankStatementLines, bankStatementTemplates } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";

// The review step of a statement upload says exactly what the import will then do, and nothing is saved until the import.

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
let org: Awaited<ReturnType<typeof createTempOrg>>;
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "staff", permissions: {}, calendar: "AD" }),
  can: () => true,
}));
const { confirmStatementImport, getLastStatementEnd, previewStatementFile, reviewStatementImport } = await import("@/app/(app)/bank-reconciliation/actions");

let bankId: string;
const csv = (lines: string[]) => Buffer.from(["Txn Date,Particulars,Debit,Credit,Balance", ...lines].join("\n")).toString("base64");
const first = csv(["01/09/2026,Cash deposit,,25000,25000", "02/09/2026,dhalan toli,4000,,21000", "no date,Opening note,,,", "03/09/2026,Fee waived,0,0,21000"]);
const lineCount = async () => (await db.select().from(bankStatementLines).where(eq(bankStatementLines.bankAccountId, bankId))).length;

beforeAll(async () => {
  org = await createTempOrg("ZZ Statement Upload");
  const [bank] = await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, "1010")));
  [{ id: bankId }] = await db.insert(bankAccounts).values({ tenantId: org.tenantId, accountName: "Upload Bank", bankName: "ADBL", chartOfAccountsLink: bank.id }).returning();
});
afterAll(async () => {
  await db.delete(bankStatementLines).where(eq(bankStatementLines.tenantId, org.tenantId));
  await org.remove();
});

describe("uploading a bank statement", () => {
  it("guesses the columns, then reviews the file without saving anything", async () => {
    expect(await getLastStatementEnd(bankId)).toBeNull();
    const p = await previewStatementFile({ bankAccountId: bankId, fileName: "sep.csv", base64: first });
    expect(p).toMatchObject({ suggestedFrom: "guessed", bankLabel: "ADBL", lastStatementEnd: null, totalRows: 4 });
    expect(p.suggestedMapping).toEqual({ date: "Txn Date", description: "Particulars", debit: "Debit", credit: "Credit", balance: "Balance" });

    const r = await reviewStatementImport({ bankAccountId: bankId, fileName: "sep.csv", base64: first, mapping: p.suggestedMapping! });
    expect(r).toMatchObject({ totalRows: 4, newLines: 2, duplicates: 0, from: "2026-09-01", to: "2026-09-02", moneyIn: 25000, moneyInLines: 1, moneyOut: 4000, moneyOutLines: 1, problem: null });
    expect(r.skippedRows.map((s) => [s.line, s.reason])).toEqual([[3, "no_date"], [4, "no_amount"]]);
    expect(await lineCount()).toBe(0);
  });

  it("imports what the review said, remembers the columns, and a second upload skips what is already in", async () => {
    const mapping = (await previewStatementFile({ bankAccountId: bankId, fileName: "sep.csv", base64: first })).suggestedMapping!;
    expect(await confirmStatementImport({ bankAccountId: bankId, fileName: "sep.csv", base64: first, mapping, saveAsTemplateName: "ADBL statement" })).toEqual({ imported: 2, duplicates: 0, skipped: 2 });
    expect(await lineCount()).toBe(2);
    expect(await db.select().from(bankStatementTemplates).where(eq(bankStatementTemplates.bankAccountId, bankId))).toHaveLength(1);
    expect(await getLastStatementEnd(bankId)).toBe("2026-09-02");

    const overlap = csv(["02/09/2026,dhalan toli,4000,,21000", "05/09/2026,AC-NPR14,8,,20992"]);
    const p = await previewStatementFile({ bankAccountId: bankId, fileName: "sep2.csv", base64: overlap });
    expect(p.suggestedFrom).toBe("saved");
    const r = await reviewStatementImport({ bankAccountId: bankId, fileName: "sep2.csv", base64: overlap, mapping: p.suggestedMapping! });
    expect(r).toMatchObject({ newLines: 1, duplicates: 1, moneyOut: 8, problem: null });
    expect(await confirmStatementImport({ bankAccountId: bankId, fileName: "sep2.csv", base64: overlap, mapping: p.suggestedMapping!, saveAsTemplateName: "" })).toEqual({ imported: 1, duplicates: 1, skipped: 0 });
  });

  it("says plainly when there is nothing new, and the import refuses the same way", async () => {
    const mapping = (await previewStatementFile({ bankAccountId: bankId, fileName: "sep.csv", base64: first })).suggestedMapping!;
    const r = await reviewStatementImport({ bankAccountId: bankId, fileName: "sep.csv", base64: first, mapping });
    expect(r).toMatchObject({ newLines: 0, duplicates: 2, problem: "Every row in this file has already been imported for this bank account" });
    await expect(confirmStatementImport({ bankAccountId: bankId, fileName: "sep.csv", base64: first, mapping, saveAsTemplateName: "" })).rejects.toThrow(/already been imported/);
    expect(await lineCount()).toBe(3);
  });
});
