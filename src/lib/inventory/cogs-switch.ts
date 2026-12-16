import { and, eq, max, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { journalEntries, journalLines, purchaseBills, salesInvoices, stockMovements } from "@/db/schema";
import { findControlAccount } from "@/lib/ledger/control-accounts";
import { getOrCreatePurchasesAccount } from "@/lib/ledger/purchases-accounts";
import { postJournalEntry, reverseJournalEntry } from "@/lib/ledger/post";
import { assertPeriodOpen } from "@/lib/compliance/period-lock";
import { formatDate, todayIso } from "@/lib/calendar";
import { takeOutAllStock } from "./stock";
import { ensurePurchaseGroups, type PurchaseGroups } from "@/lib/ledger/cost-groups";
import { listWaitingPurchases } from "@/lib/purchases/pending-to-groups";
import { isItemPurchase } from "./record-method";

// Turning Track COGS off: what is in the books already, and (only if asked) moving the Inventory balance to cost. Plain server helpers: the settings
// actions check the permission first.

const round2 = (n: number) => Math.round(n * 100) / 100;

export type CogsSwitchSummary = {
  /** Stockable purchases entered with items. */
  itemPurchases: number;
  /** Purchases recorded by amount whose items are still to be added. */
  pendingPurchases: number;
  /** What they hold, and the groups they can be recorded in. */
  pendingAmount: number;
  groups: PurchaseGroups;
  /** Sales invoices that took goods out of stock, so they carry a cost of goods sold. */
  stockSales: number;
  /** The Inventory account's balance. */
  inventoryBalance: number;
  /** The earliest date the balance can be moved to cost: nothing on stock or Inventory is dated after it. */
  earliestMoveDate: string | null;
};

async function inventoryAccount(tenantId: string) {
  return findControlAccount(tenantId, ["1200"], "Inventory");
}

export async function getCogsSwitchSummary(tenantId: string): Promise<CogsSwitchSummary> {
  const inventory = await inventoryAccount(tenantId);
  const [bills, sales, [lastMove], ledger, waiting, groups] = await Promise.all([
    db
      .select({ detailsPending: purchaseBills.detailsPending, lineItems: purchaseBills.lineItems })
      .from(purchaseBills)
      .where(and(eq(purchaseBills.tenantId, tenantId), eq(purchaseBills.purchaseType, "credit"), ne(purchaseBills.status, "void"))),
    db
      .selectDistinct({ id: salesInvoices.id })
      .from(salesInvoices)
      .innerJoin(stockMovements, and(eq(stockMovements.sourceId, salesInvoices.id), eq(stockMovements.sourceType, "sale"), eq(stockMovements.tenantId, tenantId)))
      .where(and(eq(salesInvoices.tenantId, tenantId), ne(salesInvoices.status, "void"))),
    db.select({ date: max(stockMovements.movementDate) }).from(stockMovements).where(eq(stockMovements.tenantId, tenantId)),
    inventory
      ? db
          .select({ balance: sql<string>`coalesce(sum(${journalLines.debitAmount} - ${journalLines.creditAmount}), 0)`, date: max(journalEntries.entryDate) })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
          .where(and(eq(journalEntries.tenantId, tenantId), eq(journalLines.accountId, inventory.id)))
      : Promise.resolve([] as { balance: string; date: string | null }[]),
    listWaitingPurchases(tenantId),
    ensurePurchaseGroups(tenantId),
  ]);
  const dates = [lastMove?.date ?? null, ledger[0]?.date ?? null].filter((d): d is string => Boolean(d)).sort();
  return {
    itemPurchases: bills.filter((b) => !b.detailsPending && isItemPurchase(b)).length,
    pendingPurchases: waiting.length,
    pendingAmount: round2(waiting.reduce((s, w) => s + w.amount, 0)),
    groups,
    stockSales: sales.length,
    inventoryBalance: round2(Number(ledger[0]?.balance ?? 0)),
    earliestMoveDate: dates.at(-1) ?? null,
  };
}

/**
 * Moves the whole Inventory balance to the Purchases account in one voucher on `date`, and takes the remaining quantities out of stock with it, so the
 * stock records and the ledger agree at nil. Nothing may be dated after it. Returns the amount moved.
 */
export async function moveStockToCost(tenantId: string, userId: string, date: string): Promise<{ date: string; amount: number }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Choose the date to move the stock to cost");
  if (date > todayIso()) throw new Error("The date can't be in the future");
  const { inventoryBalance, earliestMoveDate } = await getCogsSwitchSummary(tenantId);
  if (earliestMoveDate && date < earliestMoveDate) throw new Error(`There are stock or Inventory entries up to ${formatDate(earliestMoveDate, "AD")}. Choose that date or a later one.`);
  await assertPeriodOpen(tenantId, date);

  let entryId: string | null = null;
  if (Math.abs(inventoryBalance) >= 0.005) {
    const inventory = await inventoryAccount(tenantId);
    if (!inventory) throw new Error("No Inventory account found in the Chart of Accounts");
    const purchases = await getOrCreatePurchasesAccount(tenantId);
    const amount = Math.abs(inventoryBalance);
    const [debit, credit] = inventoryBalance > 0 ? [purchases.id, inventory.id] : [inventory.id, purchases.id];
    const description = "Inventory moved to cost: Track COGS turned off";
    const entry = await postJournalEntry({
      tenantId,
      entryDate: date,
      sourceType: "stock_adjustment",
      sourceId: tenantId,
      memo: description,
      createdBy: userId,
      lines: [
        { accountId: debit, debitAmount: amount, description },
        { accountId: credit, creditAmount: amount, description },
      ],
    });
    entryId = entry.id;
  }
  try {
    await takeOutAllStock(tenantId, { date, sourceType: "tracking_off", sourceId: tenantId, userId, note: "Moved to cost: Track COGS turned off" });
  } catch (e) {
    if (entryId) await reverseJournalEntry(tenantId, entryId, userId, "Rolled back: stock could not be moved to cost").catch(() => {});
    throw e;
  }
  return { date, amount: inventoryBalance };
}
