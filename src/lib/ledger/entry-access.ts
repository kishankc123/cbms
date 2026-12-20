import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { customers, journalEntries, journalLines, vendors } from "@/db/schema";
import { getCashBankAccounts } from "./cash-bank-accounts";

// Which transactions a report may open in its pop-up. Each report is allowed by its own tick, and may only open the entries it
// is about: a customer statement opens entries that touch a customer receivable account, a supplier statement ones that touch a
// supplier payable account, the Cash and Bank books ones that touch a cash or bank account. The Ledger, Journal Report and
// Transaction Register (chart of accounts) may open any. Plain server helper; the action checks the permission first.

export type EntryScope = "ledger" | "bank" | "sales" | "purchases";

/** The reports that open their entries with each scope: any one of them allows it. */
export const SCOPE_REPORTS: Record<EntryScope, string[]> = {
  ledger: ["ledger", "journal-report", "transaction-register"],
  bank: ["bank-book", "cash-book"],
  sales: ["customer-statement", "trade-receivables"],
  purchases: ["supplier-statement", "trade-payables"],
};

async function touches(entryId: string, accountIds: string[]): Promise<boolean> {
  if (accountIds.length === 0) return false;
  const [hit] = await db
    .select({ id: journalLines.id })
    .from(journalLines)
    .where(and(eq(journalLines.journalEntryId, entryId), inArray(journalLines.accountId, accountIds)))
    .limit(1);
  return Boolean(hit);
}

export async function entryInScope(tenantId: string, entryId: string, scope: EntryScope): Promise<boolean> {
  // An entry of another organization is out of every scope, whatever the report.
  const [own] = await db.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.id, entryId), eq(journalEntries.tenantId, tenantId))).limit(1);
  if (!own) return false;
  switch (scope) {
    case "ledger":
      return true;
    case "bank":
      return touches(entryId, (await getCashBankAccounts(tenantId)).flatMap((g) => [g.id, ...g.children.map((c) => c.id)]));
    case "sales":
      return touches(entryId, (await db.select({ id: customers.receivableAccountId }).from(customers).where(eq(customers.tenantId, tenantId))).map((r) => r.id).filter((x): x is string => Boolean(x)));
    case "purchases":
      return touches(entryId, (await db.select({ id: vendors.payableAccountId }).from(vendors).where(eq(vendors.tenantId, tenantId))).map((r) => r.id).filter((x): x is string => Boolean(x)));
  }
}
