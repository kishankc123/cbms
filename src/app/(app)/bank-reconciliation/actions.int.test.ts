import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, auditLog, bankAccounts, bankInstitutions, bankReconciliations, bankStatementLines, journalEntries, journalLines, paymentModeAccounts, paymentModes } from "@/db/schema";
import { seedPaymentModes } from "@/lib/payment-modes";
import { saveInstitution } from "@/lib/banking/institutions";
import { createTempOrg } from "@/test/temp-org";
import { createSubAccount } from "@/lib/ledger/control-accounts";
import { postJournalEntry } from "@/lib/ledger/post";
import { assertSourceNotReconciled } from "@/lib/ledger/reconciliation-guards";
import { DEFAULT_RECONCILE_VIEW, type ReconcileView } from "@/lib/banking/reconcile-list";
import { assertNoLaterPayments } from "@/lib/ledger/account-guards";

let org: Awaited<ReturnType<typeof createTempOrg>>;
let other: Awaited<ReturnType<typeof createTempOrg>>;

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "owner", permissions: {}, calendar: "AD" }),
  can: () => true,
}));

const A = await import("./actions");
const everything: ReconcileView = { ...DEFAULT_RECONCILE_VIEW, tab: "all", size: 200 };

const acct = async (tenantId: string, code: string) => (await db.select().from(accounts).where(and(eq(accounts.tenantId, tenantId), eq(accounts.code, code))))[0];
let bankId: string;
let bankLedgerId: string;
let salesId: string;

const csv = (rows: string[]) => Buffer.from(["Date,Description,Amount", ...rows].join("\n")).toString("base64");
const importRows = (rows: string[]) =>
  A.confirmStatementImport({ bankAccountId: bankId, fileName: "stmt.csv", base64: csv(rows), mapping: { date: "Date", description: "Description", amount: "Amount" }, saveAsTemplateName: "" });
const stmtLines = () => db.select().from(bankStatementLines).where(eq(bankStatementLines.bankAccountId, bankId));
const dr = async (date: string, amount: number, sourceId?: string) => {
  const entry = await postJournalEntry({
    tenantId: org.tenantId,
    entryDate: date,
    sourceType: "manual",
    sourceId,
    createdBy: org.userId,
    lines: amount > 0 ? [{ accountId: bankLedgerId, debitAmount: amount }, { accountId: salesId, creditAmount: amount }] : [{ accountId: salesId, debitAmount: -amount }, { accountId: bankLedgerId, creditAmount: -amount }],
  });
  return (await db.select().from(journalLines).where(and(eq(journalLines.journalEntryId, entry.id), eq(journalLines.accountId, bankLedgerId))))[0];
};

beforeAll(async () => {
  org = await createTempOrg("ZZ Bank Rec Test");
  other = await createTempOrg("ZZ Bank Rec Other");
  salesId = (await acct(org.tenantId, "4000")).id;
  const bankGroup = await acct(org.tenantId, "1010");
  bankLedgerId = (await createSubAccount(org.tenantId, bankGroup, "Test Bank")).id;
});
afterAll(async () => {
  await org.remove();
  await other.remove();
});

describe("bank account setup", () => {
  it("only links this organization's Cash/Bank accounts, once, at the lowest level", async () => {
    const base = { bankName: "B", accountName: "Main", accountNumber: "", branch: "", currency: "NPR", openingBalance: 0 };
    await expect(A.createBankAccount({ ...base, chartOfAccountsLink: salesId })).rejects.toThrow(/Cash or Bank/);
    await expect(A.createBankAccount({ ...base, chartOfAccountsLink: (await acct(other.tenantId, "1010")).id })).rejects.toThrow(/Chart of Accounts/);
    await expect(A.createBankAccount({ ...base, chartOfAccountsLink: (await acct(org.tenantId, "1010")).id })).rejects.toThrow(/sub-accounts/);

    await A.createBankAccount({ ...base, chartOfAccountsLink: bankLedgerId, openingBalance: 5000 });
    const [b] = await db.select().from(bankAccounts).where(eq(bankAccounts.tenantId, org.tenantId));
    bankId = b.id;
    await expect(A.createBankAccount({ ...base, accountName: "Again", chartOfAccountsLink: bankLedgerId })).rejects.toThrow(/already linked/);
  });

  it("posts the opening balance to the ledger, and re-posts it when it changes", async () => {
    const balance = async () => {
      const lines = await db
        .select({ d: journalLines.debitAmount, c: journalLines.creditAmount })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
        .where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalLines.accountId, bankLedgerId)));
      return lines.reduce((s, r) => s + Number(r.d) - Number(r.c), 0);
    };
    expect(await balance()).toBe(5000);
    await A.updateBankAccount({ bankAccountId: bankId, bankName: "B", accountName: "Main", accountNumber: "", branch: "", currency: "NPR", chartOfAccountsLink: bankLedgerId, openingBalance: 6000 });
    expect(await balance()).toBe(6000);
  });

  it("won't switch off an account that still holds money", async () => {
    await expect(A.setBankAccountActive({ bankAccountId: bankId, isActive: false })).rejects.toThrow(/still holds/);
  });
});

describe("statement import", () => {
  it("keeps genuine repeat transactions, and refuses a file it has already taken", async () => {
    const rows = ["2026-09-01,Deposit,100", "2026-09-01,Deposit,100", "2026-09-02,Fee,-10"];
    expect((await importRows(rows)).imported).toBe(3);
    expect((await stmtLines()).length).toBe(3);
    await expect(importRows(rows)).rejects.toThrow(/already been imported/);
  });
  it("refuses a bank account from another organization", async () => {
    await expect(A.confirmStatementImport({ bankAccountId: crypto.randomUUID(), fileName: "s.csv", base64: csv(["2026-09-03,X,5"]), mapping: { date: "Date", description: "Description", amount: "Amount" }, saveAsTemplateName: "" })).rejects.toThrow(/Bank account not found/);
  });
});

describe("matching", () => {
  it("checks the lines before matching, and never matches a line twice", async () => {
    // the opening balance also sits on the bank ledger, dated at the start of the fiscal year
    const l1 = await dr("2026-09-01", 100, crypto.randomUUID());
    const l2 = await dr("2026-09-01", 100, crypto.randomUUID());
    const fee = await dr("2026-09-02", -10);
    const [s1, s2, sFee] = (await stmtLines()).sort((a, b) => a.transactionDate.localeCompare(b.transactionDate) || Number(b.amount) - Number(a.amount));

    await expect(A.confirmMatch({ bankAccountId: bankId, statementLineIds: [s1.id], journalLineIds: [fee.id], matchType: "manual" })).rejects.toThrow(/don't agree/);

    // a ledger line from another organization is refused
    const foreignBank = await acct(other.tenantId, "1000");
    const foreignSales = await acct(other.tenantId, "4000");
    const foreignEntry = await postJournalEntry({ tenantId: other.tenantId, entryDate: "2026-09-01", sourceType: "manual", createdBy: other.userId, lines: [{ accountId: foreignBank.id, debitAmount: 100 }, { accountId: foreignSales.id, creditAmount: 100 }] });
    const [foreignLine] = await db.select().from(journalLines).where(and(eq(journalLines.journalEntryId, foreignEntry.id), eq(journalLines.accountId, foreignBank.id)));
    await expect(A.confirmMatch({ bankAccountId: bankId, statementLineIds: [s1.id], journalLineIds: [foreignLine.id], matchType: "manual" })).rejects.toThrow(/aren't postings to this bank account/);

    await A.confirmMatch({ bankAccountId: bankId, statementLineIds: [s1.id], journalLineIds: [l1.id], matchType: "manual" });
    // the same ledger line can't back a second statement line, nor a matched statement line a second ledger line
    await expect(A.confirmMatch({ bankAccountId: bankId, statementLineIds: [s2.id], journalLineIds: [l1.id], matchType: "manual" })).rejects.toThrow(/already matched/);
    await expect(A.confirmMatch({ bankAccountId: bankId, statementLineIds: [s1.id], journalLineIds: [l2.id], matchType: "manual" })).rejects.toThrow(/already matched/);

    await A.confirmMatch({ bankAccountId: bankId, statementLineIds: [s2.id], journalLineIds: [l2.id], matchType: "manual" });
    await A.confirmMatch({ bankAccountId: bankId, statementLineIds: [sFee.id], journalLineIds: [fee.id], matchType: "manual" });
  });

  it("can't create a transaction against the bank account itself", async () => {
    await importRows(["2026-09-04,Interest,7"]);
    const line = (await stmtLines()).find((l) => l.description === "Interest")!;
    await expect(A.createBankTransaction({ statementLineId: line.id, bankAccountId: bankId, comment: "Interest", splits: [{ offsetAccountId: bankLedgerId, amount: 7 }] })).rejects.toThrow(/bank account itself/);
    const before = (await db.select().from(journalEntries).where(eq(journalEntries.tenantId, org.tenantId))).length;
    await A.createBankTransaction({ statementLineId: line.id, bankAccountId: bankId, comment: "Interest", splits: [{ offsetAccountId: salesId, amount: 7 }] });
    expect((await db.select().from(journalEntries).where(eq(journalEntries.tenantId, org.tenantId))).length).toBe(before + 1);
    expect((await stmtLines()).find((l) => l.id === line.id)!.matchStatus).toBe("matched");
  });
});

describe("marking a period reconciled", () => {
  it("is refused while something is unmatched or unexplained, then works and closes the period", async () => {
    // an unmatched ledger line and an unmatched bank line
    await dr("2026-09-05", 40);
    await importRows(["2026-09-05,Unmatched,25"]);
    const blocked = await A.previewReconciliation({ bankAccountId: bankId, periodEnd: "2026-09-10" });
    expect(blocked.blockers.join(" ")).toMatch(/bank statement line/);
    expect(blocked.blockers.join(" ")).toMatch(/explained/);
    await expect(A.markReconciled({ bankAccountId: bankId, periodEnd: "2026-09-10" })).rejects.toThrow(/aren't matched/);
  });

  it("closes the period to posting, editing and overlapping periods once the balances agree", async () => {
    // a second bank account with nothing else on it is the simplest way to see a period close
    const bank2Ledger = (await createSubAccount(org.tenantId, await acct(org.tenantId, "1010"), "Second Bank")).id;
    await A.createBankAccount({ bankName: "B2", accountName: "Second", accountNumber: "", branch: "", currency: "NPR", chartOfAccountsLink: bank2Ledger, openingBalance: 0 });
    const [b2] = await db.select().from(bankAccounts).where(and(eq(bankAccounts.tenantId, org.tenantId), eq(bankAccounts.chartOfAccountsLink, bank2Ledger)));
    await A.confirmStatementImport({ bankAccountId: b2.id, fileName: "s.csv", base64: csv(["2026-08-01,In,500"]), mapping: { date: "Date", description: "Description", amount: "Amount" }, saveAsTemplateName: "" });
    const entry = await postJournalEntry({ tenantId: org.tenantId, entryDate: "2026-08-01", sourceType: "manual", sourceId: "00000000-0000-0000-0000-0000000000aa", createdBy: org.userId, lines: [{ accountId: bank2Ledger, debitAmount: 500 }, { accountId: salesId, creditAmount: 500 }] });
    const [jl] = await db.select().from(journalLines).where(and(eq(journalLines.journalEntryId, entry.id), eq(journalLines.accountId, bank2Ledger)));
    const [sl] = await db.select().from(bankStatementLines).where(eq(bankStatementLines.bankAccountId, b2.id));
    await A.confirmMatch({ bankAccountId: b2.id, statementLineIds: [sl.id], journalLineIds: [jl.id], matchType: "manual" });

    await expect(A.markReconciled({ bankAccountId: b2.id, periodEnd: "2099-01-01" })).rejects.toThrow(/future/);
    await A.markReconciled({ bankAccountId: b2.id, periodEnd: "2026-08-31" });
    const [rec] = await db.select().from(bankReconciliations).where(eq(bankReconciliations.bankAccountId, b2.id));
    expect(rec.status).toBe("reconciled");
    expect(Number(rec.statementBalance)).toBe(500);
    expect(Number(rec.ledgerBalance)).toBe(500);

    // periods never overlap
    await expect(A.markReconciled({ bankAccountId: b2.id, periodEnd: "2026-08-15" })).rejects.toThrow(/already reconciled/);
    // nothing can be posted into the reconciled period
    await expect(postJournalEntry({ tenantId: org.tenantId, entryDate: "2026-08-10", sourceType: "manual", createdBy: org.userId, lines: [{ accountId: bank2Ledger, debitAmount: 5 }, { accountId: salesId, creditAmount: 5 }] })).rejects.toThrow(/reconciled for/);
    // a document with a matched bank line can't be edited or voided underneath the match
    await expect(assertSourceNotReconciled(org.tenantId, "00000000-0000-0000-0000-0000000000aa", "invoice")).rejects.toThrow(/unmatch it/);
    await expect(assertNoLaterPayments(org.tenantId, "sales_invoice", "00000000-0000-0000-0000-0000000000aa", "invoice")).rejects.toThrow(/unmatch it/);
    // and a new statement can't add transactions inside it
    await expect(A.confirmStatementImport({ bankAccountId: b2.id, fileName: "s.csv", base64: csv(["2026-08-20,Late,9"]), mapping: { date: "Date", description: "Description", amount: "Amount" }, saveAsTemplateName: "" })).rejects.toThrow(/already reconciled/);
  });
});

describe("the Home overview of bank accounts", () => {
  it("gives each account the same balances and counts as its own reconciliation screen, and only this organization's accounts", async () => {
    const overview = await A.getReconciliationOverview();
    const mine = await db.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.tenantId, org.tenantId));
    expect(overview.length).toBeGreaterThan(0);
    expect(overview.every((a) => mine.some((m) => m.id === a.id))).toBe(true);
    for (const a of overview) {
      const ws = await A.getReconciliationPage(a.id, everything);
      expect(a.statementBalance).toBe(ws.statementBalance);
      expect(a.ledgerBalance).toBe(ws.ledgerBalance);
      expect(a.difference).toBe(ws.difference);
      expect(a.unreconciled).toBe(ws.counts.all);
      expect(a.updatedUpTo).toBe(ws.rows[0]?.line.transactionDate ?? null);
      expect(a.kind).toBe("bank");
    }
  }, 120_000);
});

describe("the single list: OK all, and what a match was made to", () => {
  const refCsv = (rows: string[]) => Buffer.from(["Date,Description,Amount,Reference", ...rows].join("\n")).toString("base64");
  const post = async (date: string, amount: number, referenceNumber: string, memo: string) => {
    const entry = await postJournalEntry({ tenantId: org.tenantId, entryDate: date, sourceType: "manual", createdBy: org.userId, referenceNumber, memo, lines: [{ accountId: bankLedgerId, debitAmount: amount }, { accountId: salesId, creditAmount: amount }] });
    return (await db.select().from(journalLines).where(and(eq(journalLines.journalEntryId, entry.id), eq(journalLines.accountId, bankLedgerId))))[0];
  };

  it("confirms only the exact suggestions, leaves the rest, and shows each confirmed bank line what it was matched to", async () => {
    // two exact matches (same amount, same day, same reference, same words) and one bank line with nothing in the books
    await post("2026-11-03", 1234.5, "REF-OKA", "Sale to Alpha");
    await post("2026-11-03", 2345.5, "REF-OKB", "Sale to Beta");
    await A.confirmStatementImport({
      bankAccountId: bankId,
      fileName: "ok-all.csv",
      base64: refCsv(["2026-11-03,Sale to Alpha,1234.50,REF-OKA", "2026-11-03,Sale to Beta,2345.50,REF-OKB", "2026-11-03,Nothing in the books,99.99,"]),
      mapping: { date: "Date", description: "Description", amount: "Amount", reference: "Reference" },
      saveAsTemplateName: "",
    });

    const result = await A.confirmExactMatches(bankId);
    expect(result.confirmed).toBeGreaterThanOrEqual(2);

    const lines = await stmtLines();
    const alpha = lines.find((l) => l.description === "Sale to Alpha")!;
    const orphan = lines.find((l) => l.description === "Nothing in the books")!;
    expect(alpha.matchStatus).toBe("matched");
    expect(orphan.matchStatus).toBe("unmatched");

    const ws = await A.getReconciliationPage(bankId, everything);
    const shown = ws.rows.find((r) => r.line.id === alpha.id)!;
    expect(shown.state).toBe("matched");
    expect(shown.entries).toEqual([{ date: "2026-11-03", text: "Sale to Alpha", amount: 1234.5 }]);

    // nothing exact is left to confirm, so asking again confirms nothing and breaks nothing
    expect(await A.confirmExactMatches(bankId)).toEqual({ confirmed: 0, skipped: 0 });
  }, 150_000);
});

describe("creating a transaction from a bank line: split, comment, and only the difference", () => {
  const csvOf = (rows: string[]) => Buffer.from(["Date,Description,Amount", ...rows].join("\n")).toString("base64");
  const bring = async (rows: string[]) =>
    A.confirmStatementImport({ bankAccountId: bankId, fileName: "t.csv", base64: csvOf(rows), mapping: { date: "Date", description: "Description", amount: "Amount" }, saveAsTemplateName: "" });
  const lineOf = async (description: string) => (await stmtLines()).find((l) => l.description === description)!;
  let otherIncomeId: string;
  let miscExpenseId: string;
  const linesOfEntry = async (memo: string) => {
    const [entry] = await db.select().from(journalEntries).where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalEntries.memo, memo)));
    return db.select().from(journalLines).where(eq(journalLines.journalEntryId, entry.id));
  };

  beforeAll(async () => {
    otherIncomeId = (await acct(org.tenantId, "4100")).id;
    miscExpenseId = (await acct(org.tenantId, "5900")).id;
  });

  it("splits one bank line over several accounts, with a comment, and matches it", async () => {
    await bring(["2026-12-01,Mixed deposit,100"]);
    const line = await lineOf("Mixed deposit");
    await A.createBankTransaction({ statementLineId: line.id, bankAccountId: bankId, comment: "Shop sales and a refund", splits: [{ offsetAccountId: salesId, amount: 60 }, { offsetAccountId: otherIncomeId, amount: 40 }] });
    expect((await lineOf("Mixed deposit")).matchStatus).toBe("matched");
    const posted = await linesOfEntry("Shop sales and a refund");
    expect(posted).toHaveLength(3);
    expect(posted.filter((l) => l.accountId === bankLedgerId).map((l) => Number(l.debitAmount))).toEqual([100]);
    expect(posted.filter((l) => l.accountId === salesId).map((l) => Number(l.creditAmount))).toEqual([60]);
    expect(posted.filter((l) => l.accountId === otherIncomeId).map((l) => Number(l.creditAmount))).toEqual([40]);
  });

  it("refuses amounts that don't add up, with the numbers in the message", async () => {
    await bring(["2026-12-02,Short split,100"]);
    const line = await lineOf("Short split");
    await expect(A.createBankTransaction({ statementLineId: line.id, bankAccountId: bankId, comment: "x", splits: [{ offsetAccountId: salesId, amount: 60 }] })).rejects.toThrow(/add up to 60.00, but this transaction is for 100.00/);
    await expect(A.createBankTransaction({ statementLineId: line.id, bankAccountId: bankId, comment: "x", splits: [] })).rejects.toThrow(/Select the account/);
    expect((await lineOf("Short split")).matchStatus).toBe("unmatched");
  });

  it("records only the difference when entries already cover part of the line, and matches everything together", async () => {
    // a deposit of 1,490: two receipts of 700 and 800 are in the books, and the bank kept a 10 fee
    const r1 = await dr("2026-12-03", 700, crypto.randomUUID());
    const r2 = await dr("2026-12-03", 800, crypto.randomUUID());
    await bring(["2026-12-03,Deposit less fee,1490"]);
    const line = await lineOf("Deposit less fee");
    await A.createBankTransaction({ statementLineId: line.id, bankAccountId: bankId, comment: "Bank fee on deposit", alongsideJournalLineIds: [r1.id, r2.id], splits: [{ offsetAccountId: miscExpenseId, amount: 10 }] });
    // the new entry is the 10 fee going out of the bank (the deposit is 10 short of the receipts)
    const fee = await linesOfEntry("Bank fee on deposit");
    expect(fee.filter((l) => l.accountId === bankLedgerId).map((l) => Number(l.creditAmount))).toEqual([10]);
    expect(fee.filter((l) => l.accountId === miscExpenseId).map((l) => Number(l.debitAmount))).toEqual([10]);
    expect((await lineOf("Deposit less fee")).matchStatus).toBe("matched");
  });

  it("refuses to record a difference when the chosen entries already cover the whole line", async () => {
    const r = await dr("2026-12-04", 55, crypto.randomUUID());
    await bring(["2026-12-04,Exactly covered,55"]);
    const line = await lineOf("Exactly covered");
    await expect(A.createBankTransaction({ statementLineId: line.id, bankAccountId: bankId, comment: "x", alongsideJournalLineIds: [r.id], splits: [{ offsetAccountId: salesId, amount: 1 }] })).rejects.toThrow(/already add up to the whole bank amount/);
  });

  it("offers each account with where it sits, and marks a heading that has sub-accounts", async () => {
    const options = await A.getOffsetAccountOptions();
    const bankGroup = options.find((o) => o.code === "1010")!;
    expect(bankGroup.hasChildren).toBe(true); // the test bank is a sub-account of the Bank group
    expect(options.find((o) => o.code === "4100")).toMatchObject({ category: "income", subCategory: "Revenue", hasChildren: false });
  });
});

describe("flagging a bank line for review", () => {
  const csvOf = (rows: string[]) => Buffer.from(["Date,Description,Amount", ...rows].join("\n")).toString("base64");

  it("flags with a note, shows it on the line and the Home count, and takes it off again", async () => {
    await A.confirmStatementImport({ bankAccountId: bankId, fileName: "flag.csv", base64: csvOf(["2027-01-05,Looks odd,321.09"]), mapping: { date: "Date", description: "Description", amount: "Amount" }, saveAsTemplateName: "" });
    const line = (await stmtLines()).find((l) => l.description === "Looks odd")!;
    const flaggedNow = async () => (await A.getReconciliationPage(bankId, everything)).rows.find((r) => r.line.id === line.id)!.line;
    const homeCount = async () => (await A.getReconciliationOverview()).find((a) => a.id === bankId)!.flagged;
    expect(await flaggedNow()).toMatchObject({ flagged: false, flagNote: null });
    const before = await homeCount();

    await A.setLineFlag({ statementLineId: line.id, flagged: true, note: "  Customer says this was not theirs  " });
    expect(await flaggedNow()).toMatchObject({ flagged: true, flagNote: "Customer says this was not theirs" });
    expect(await homeCount()).toBe(before + 1);
    expect((await db.select().from(auditLog).where(and(eq(auditLog.entityId, line.id), eq(auditLog.action, "bank_line_flagged")))).length).toBe(1);

    // flagging changes nothing about matching or the books
    expect((await stmtLines()).find((l) => l.id === line.id)!.matchStatus).toBe("unmatched");

    await A.setLineFlag({ statementLineId: line.id, flagged: false });
    expect(await flaggedNow()).toMatchObject({ flagged: false, flagNote: null });
    expect(await homeCount()).toBe(before);
    expect((await db.select().from(auditLog).where(and(eq(auditLog.entityId, line.id), eq(auditLog.action, "bank_line_unflagged")))).length).toBe(1);
  }, 150_000);

  it("refuses a note that is too long, and a line that isn't there", async () => {
    const line = (await stmtLines()).find((l) => l.description === "Looks odd")!;
    await expect(A.setLineFlag({ statementLineId: line.id, flagged: true, note: "x".repeat(301) })).rejects.toThrow(/under 300 characters/);
    await expect(A.setLineFlag({ statementLineId: "00000000-0000-0000-0000-000000000000", flagged: true })).rejects.toThrow(/not found/);
  });
});

describe("adding a bank account puts it in the chart of accounts too", () => {
  const base = { bankName: "Nabil Bank", accountName: "Nabil Savings", accountNumber: "0123", branch: "Thamel", currency: "NPR" };

  it("with no ledger account chosen, makes a new account under Bank, links it once, and posts the opening balance to it", async () => {
    await A.createBankAccount({ ...base, chartOfAccountsLink: "", openingBalance: 2500 });
    const group = await acct(org.tenantId, "1010");
    const [made] = await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.name, "Nabil Savings")));
    expect(made).toMatchObject({ category: "asset", parentAccountId: group.id });
    expect(made.code).toMatch(/^1010\.\d+$/);

    const linked = await db.select().from(bankAccounts).where(and(eq(bankAccounts.tenantId, org.tenantId), eq(bankAccounts.chartOfAccountsLink, made.id)));
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({ accountName: "Nabil Savings", bankName: "Nabil Bank", accountNumber: "0123", branch: "Thamel", openingBalance: "2500.00" });

    const lines = await db
      .select({ d: journalLines.debitAmount, c: journalLines.creditAmount })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
      .where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalLines.accountId, made.id)));
    expect(lines.reduce((sum, r) => sum + Number(r.d) - Number(r.c), 0)).toBe(2500);
  });

  it("offers only Cash and Bank accounts that can still be linked, never the Bank heading", async () => {
    const options = await A.getBankAccountLedgerOptions();
    expect(options.some((o) => o.code === "1010")).toBe(false);
    expect(options.every((o) => o.code === "1000" || o.code.startsWith("1000.") || o.code.startsWith("1010."))).toBe(true);
    expect(options.some((o) => o.name === "Nabil Savings")).toBe(false);
  });

  it("refuses to link the Bank heading itself, in plain words", async () => {
    await expect(A.createBankAccount({ ...base, accountName: "Heading", chartOfAccountsLink: (await acct(org.tenantId, "1010")).id, openingBalance: 0 })).rejects.toThrow(/heading/);
  });
});

describe("picking the bank or wallet from the list", () => {
  const base = { bankName: "", accountName: "Savings", accountNumber: "9", branch: "", currency: "NPR", chartOfAccountsLink: "", openingBalance: 0 };
  const modeIdsOf = async (ledgerId: string) => (await db.select({ id: paymentModeAccounts.modeId }).from(paymentModeAccounts).where(eq(paymentModeAccounts.accountId, ledgerId))).map((r) => r.id).sort();
  let institutionId: string;
  let transfer: string;
  let cheque: string;

  afterAll(async () => {
    await db.delete(bankAccounts).where(eq(bankAccounts.institutionId, institutionId));
    await db.delete(bankInstitutions).where(eq(bankInstitutions.id, institutionId));
  });

  it("saves the bank or wallet with the account, using its name, and the payment modes ticked", async () => {
    await saveInstitution({ countryCode: "NP", name: "ZZ Pick Bank", kind: "bank", isActive: true });
    [{ id: institutionId }] = await db.select({ id: bankInstitutions.id }).from(bankInstitutions).where(eq(bankInstitutions.name, "ZZ Pick Bank"));
    await seedPaymentModes(org.tenantId);
    const modes = await db.select().from(paymentModes).where(eq(paymentModes.tenantId, org.tenantId));
    transfer = modes.find((m) => m.name === "Bank transfer")!.id;
    cheque = modes.find((m) => m.name === "Cheque")!.id;

    await A.createBankAccount({ ...base, bankName: "ignored", institutionId, modeIds: [transfer] });
    const [made] = await db.select().from(bankAccounts).where(eq(bankAccounts.institutionId, institutionId));
    expect(made).toMatchObject({ bankName: "ZZ Pick Bank", accountName: "Savings" });
    expect(await modeIdsOf(made.chartOfAccountsLink)).toEqual([transfer]);

    await A.updateBankAccount({ ...base, bankAccountId: made.id, institutionId, chartOfAccountsLink: made.chartOfAccountsLink, modeIds: [cheque] });
    expect(await modeIdsOf(made.chartOfAccountsLink)).toEqual([cheque]);
  });

  it("refuses a bank or wallet that is not in the list, and keeps an unlisted one typed by hand", async () => {
    await expect(A.createBankAccount({ ...base, accountName: "Nowhere", institutionId: "00000000-0000-0000-0000-000000000000" })).rejects.toThrow(/from the list/);
    await A.createBankAccount({ ...base, accountName: "By hand", bankName: "Village Co-operative" });
    const [typed] = await db.select().from(bankAccounts).where(eq(bankAccounts.accountName, "By hand"));
    expect(typed).toMatchObject({ bankName: "Village Co-operative", institutionId: null });
  });
});

describe("deleting a bank account that has no history", () => {
  const base = { bankName: "", accountNumber: "", branch: "", currency: "NPR", chartOfAccountsLink: "" };
  const row = async (name: string) => (await A.listBankAccounts()).find((b) => b.accountName === name);

  it("removes the bank account and its account in the chart, and its payment mode links", async () => {
    await seedPaymentModes(org.tenantId);
    const [transfer] = await db.select().from(paymentModes).where(and(eq(paymentModes.tenantId, org.tenantId), eq(paymentModes.name, "Bank transfer")));
    await A.createBankAccount({ ...base, accountName: "ZZ Empty", openingBalance: 0, modeIds: [transfer.id] });
    const made = (await row("ZZ Empty"))!;
    expect(made.canDelete).toBe(true);

    await A.deleteBankAccount({ bankAccountId: made.id });
    expect(await row("ZZ Empty")).toBeUndefined();
    expect(await db.select().from(accounts).where(eq(accounts.id, made.chartOfAccountsLink))).toEqual([]);
    expect(await db.select().from(paymentModeAccounts).where(eq(paymentModeAccounts.accountId, made.chartOfAccountsLink))).toEqual([]);
  });

  it("is not offered, and is refused in plain words, for an account that has transactions or is a system account", async () => {
    await A.createBankAccount({ ...base, accountName: "ZZ With opening", openingBalance: 500 });
    const withOpening = (await row("ZZ With opening"))!;
    expect(withOpening.canDelete).toBe(false);
    await expect(A.deleteBankAccount({ bankAccountId: withOpening.id })).rejects.toThrow(/transaction history/);

    const withStatements = (await A.listBankAccounts()).find((b) => b.id === bankId)!;
    expect(withStatements.canDelete).toBe(false);
    await expect(A.deleteBankAccount({ bankAccountId: bankId })).rejects.toThrow(/statements or reconciliations|transaction history/);
    await expect(A.deleteBankAccount({ bankAccountId: "00000000-0000-0000-0000-000000000000" })).rejects.toThrow(/not found/);
  });
});

describe("the list a page at a time", () => {
  const csvOf = (rows: string[]) => Buffer.from(["Date,Description,Amount", ...rows].join("\n")).toString("base64");

  it("sorts, searches and pages over the whole account, and each filter agrees with its count", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => `2027-03-${String((i % 28) + 1).padStart(2, "0")},Paged line ${i},${70000 + i}`);
    await A.confirmStatementImport({ bankAccountId: bankId, fileName: "paged.csv", base64: csvOf(rows), mapping: { date: "Date", description: "Description", amount: "Amount" }, saveAsTemplateName: "" });
    await dr("2027-03-01", 70000);
    await dr("2027-03-02", 30000);
    await dr("2027-03-02", 40001);

    const ask = (change: Partial<ReconcileView>) => A.getReconciliationPage(bankId, { ...DEFAULT_RECONCILE_VIEW, q: "paged line", ...change });
    const one = await ask({ sort: "largest" });
    const two = await ask({ sort: "largest", page: 2 });
    expect([one.total, one.rows.length, two.rows.length]).toEqual([60, 50, 10]);
    expect(one.rows[0].line.amount).toBe(70059);
    expect(new Set([...one.rows, ...two.rows].map((r) => r.line.id)).size).toBe(60);
    // one past the end gives the last page
    expect((await ask({ sort: "largest", page: 9 })).page).toBe(2);
    // an amount typed with commas is found
    expect((await ask({ q: "70,059.00" })).rows.map((r) => r.line.description)).toEqual(["Paged line 59"]);

    // a single entry, and two that add up, are found whatever page the line is on
    const lowest = await ask({ sort: "smallest" });
    expect(lowest.rows[0]).toMatchObject({ state: "likely", suggestion: { tier: "suggested" }, combination: [] });
    expect(lowest.rows[1]).toMatchObject({ state: "likely", suggestion: null });
    expect(lowest.rows[1].combination).toHaveLength(2);
    expect(lowest.rows[1].entries.map((e) => e.amount).sort()).toEqual([30000, 40001]);

    const kinds = await Promise.all((["exact", "likely", "none"] as const).map(async (kind) => ({ kind, page: await ask({ q: "", kind }) })));
    for (const { kind, page } of kinds) {
      expect(page.total).toBe(page.counts[kind]);
      expect(page.rows.every((r) => r.state === kind)).toBe(true);
    }
    expect(kinds.reduce((s, k) => s + k.page.total, 0)).toBe(one.counts.all);
    // the balances are the whole account's, whatever is being looked at
    expect([two.statementBalance, two.ledgerBalance]).toEqual([one.statementBalance, one.ledgerBalance]);

    // the two sides not yet matched explain the difference, but for the 6,000 opening balance: it is an entry in the books and never a bank line
    const lists = await A.getDifferenceLists(bankId);
    expect(lists.unmatchedBank).toHaveLength(one.counts.all);
    const gap = lists.unmatchedBank.reduce((s, l) => s + l.amount, 0) - lists.unmatchedLedger.reduce((s, l) => s + l.signedAmount, 0);
    expect(gap).toBeCloseTo(one.difference - 6000, 2);
    expect((await A.getUnmatchedLedger(bankId)).length).toBe(lists.unmatchedLedger.length);
  }, 200_000);

  it("refuses another organization's bank account", async () => {
    await expect(A.getReconciliationPage("00000000-0000-0000-0000-000000000001", DEFAULT_RECONCILE_VIEW)).rejects.toThrow(/not found/);
  });
});
