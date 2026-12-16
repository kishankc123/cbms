import { and, asc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, journalEntries, journalLines, purchaseBills, type PurchaseLineItem } from "@/db/schema";
import { logAuditEvent } from "@/lib/audit";
import { getPurchaseGroups } from "@/lib/ledger/cost-groups";
import { getOrCreatePendingPurchasesAccount, PENDING_PURCHASES_CODE } from "@/lib/ledger/purchases-accounts";
import { isDateOpenForPosting } from "@/lib/ledger/post";
import { postReclass } from "@/lib/ledger/reclass";

// Purchases recorded by amount wait in "Purchases awaiting item details" for their items. An organization that does not track COGS will never add any, so
// the amount is moved to the group the person picks, and the bill becomes an ordinary typed purchase. Only that one amount moves: the bill's number,
// supplier balance, VAT and payments stay as they are, which is why a filed VAT return or a reconciled payment does not stand in the way.

const round2 = (n: number) => Math.round(n * 100) / 100;

export type WaitingPurchase = { id: string; billNumber: string; billDate: string; vendorId: string | null; description: string | null; total: number; /** What goes to the group: without the VAT, unless the VAT is part of the cost. */ amount: number };

/** The bills still waiting, oldest first, each with the amount it holds in the waiting account. */
export async function listWaitingPurchases(tenantId: string): Promise<WaitingPurchase[]> {
  const bills = await db
    .select()
    .from(purchaseBills)
    .where(and(eq(purchaseBills.tenantId, tenantId), eq(purchaseBills.detailsPending, true), ne(purchaseBills.status, "void")))
    .orderBy(asc(purchaseBills.billDate), asc(purchaseBills.billNumber));
  if (bills.length === 0) return [];
  const held = await db
    .select({ id: journalEntries.sourceId, v: sql<string>`sum(${journalLines.debitAmount} - ${journalLines.creditAmount})` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalEntries.tenantId, tenantId), eq(accounts.code, PENDING_PURCHASES_CODE)))
    .groupBy(journalEntries.sourceId);
  const byId = new Map(held.map((h) => [h.id, round2(Number(h.v))]));
  return bills.map((b) => ({ id: b.id, billNumber: b.billNumber, billDate: b.billDate, vendorId: b.vendorId, description: b.description, total: Number(b.total), amount: byId.get(b.id) ?? 0 }));
}

export type MoveResult = { moved: number; amount: number; left: { billNumber: string; reason: string }[] };

export async function assertPurchaseGroup(tenantId: string, ids: string[]) {
  const allowed = new Set((await getPurchaseGroups(tenantId)).all.map((g) => g.id));
  if (ids.some((id) => !allowed.has(id))) throw new Error("Choose a purchase group for every bill");
}

/**
 * Moves each bill's waiting amount to its group, in one voucher per bill on the bill's own date. A bill in a closed month or fiscal year is left as it is
 * and listed, and one that fails does not stop the rest.
 */
export async function movePendingToGroups(ctx: { tenantId: string; userId: string }, picks: { billId: string; categoryId: string }[]): Promise<MoveResult> {
  const { tenantId, userId } = ctx;
  await assertPurchaseGroup(tenantId, picks.map((p) => p.categoryId));
  const waiting = new Map((await listWaitingPurchases(tenantId)).map((w) => [w.id, w]));
  const pendingId = (await getOrCreatePendingPurchasesAccount(tenantId)).id;
  const result: MoveResult = { moved: 0, amount: 0, left: [] };

  for (const { billId, categoryId } of picks) {
    const w = waiting.get(billId);
    if (!w) continue; // already moved, given its items, or void
    if (!(await isDateOpenForPosting(tenantId, w.billDate, [pendingId, categoryId]))) {
      result.left.push({ billNumber: w.billNumber, reason: "its month or fiscal year is closed" });
      continue;
    }
    // Taken first, so two people pressing the button at once cannot move the same bill twice.
    const [bill] = await db
      .update(purchaseBills)
      .set({ detailsPending: false })
      .where(and(eq(purchaseBills.id, billId), eq(purchaseBills.tenantId, tenantId), eq(purchaseBills.detailsPending, true)))
      .returning();
    if (!bill) continue;
    try {
      const exempt = Number(bill.pendingExemptAmount);
      const main = round2(Number(bill.subtotal) - exempt);
      const line = (rate: number, description: string): PurchaseLineItem => ({ itemId: null, categoryId, description, rate, quantity: 1, discount: 0 });
      const lineItems: PurchaseLineItem[] = [
        ...(main > 0 ? [line(main, bill.description ?? "")] : []),
        ...(exempt > 0 ? [{ ...line(exempt, main > 0 ? "" : bill.description ?? ""), taxTreatment: "exempt" as const }] : []),
      ];
      await db.update(purchaseBills).set({ lineItems, pendingExemptAmount: "0" }).where(and(eq(purchaseBills.id, billId), eq(purchaseBills.tenantId, tenantId)));
      if (w.amount > 0) {
        const description = `Bill ${bill.billNumber}`;
        await postReclass({
          tenantId,
          userId,
          sourceId: billId,
          referenceNumber: bill.billNumber,
          memo: `Stockable purchase ${bill.billNumber}: recorded as a purchase without item details`,
          anchorDate: bill.billDate,
          projectId: bill.projectId,
          lines: [
            { accountId: categoryId, debitAmount: w.amount, description },
            { accountId: pendingId, creditAmount: w.amount, description },
          ],
        });
      }
      result.moved++;
      result.amount = round2(result.amount + w.amount);
    } catch (e) {
      await db.update(purchaseBills).set({ detailsPending: true, lineItems: bill.lineItems, pendingExemptAmount: bill.pendingExemptAmount }).where(and(eq(purchaseBills.id, billId), eq(purchaseBills.tenantId, tenantId)));
      result.left.push({ billNumber: bill.billNumber, reason: e instanceof Error ? e.message : "it could not be saved" });
    }
  }
  if (result.moved > 0) await logAuditEvent({ tenantId, userId, action: "pending_purchases_recorded", entityType: "purchase_bill", entityId: tenantId, after: result });
  return result;
}
