import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { stockMovements } from "@/db/schema";
import { costAccountResolver } from "@/lib/ledger/cost-groups";
import { findControlAccount, getOrCreateInventoryAdjustmentAccount } from "@/lib/ledger/control-accounts";
import { isDateOpenForPosting, postJournalEntry, reverseJournalEntry } from "@/lib/ledger/post";
import { todayIso } from "@/lib/calendar";
import type { Shortfall } from "./cost";
import { shortfallPostings } from "./shortfall-rules";
import { moveShortfall, type ActiveEvent } from "./stock";

// Goods sold before they were bought are costed at a guess (the average, or the standard price). When the purchase comes in, the difference between that and
// what was paid is moved from Inventory to where the sale's cost went, on the day of the purchase. What should be there comes from replaying the item's history;
// this brings the books to it, so a purchase or a sale that is edited, voided or entered late takes its correction along. Safe to run again.

export type ItemShortfalls = { itemId: string; name: string; events: ActiveEvent[]; shortfalls: Shortfall[] };

/** Returns how much cost was moved per item (only items where something changed). */
export async function syncShortfalls(tenantId: string, plans: ItemShortfalls[], opts: { userId: string; reason: string; describe: (pairs: { sourceType: string | null; sourceId: string | null }[]) => Promise<Map<string, string>> }): Promise<Map<string, number>> {
  const done = new Map<string, number>();
  if (plans.length === 0) return done;
  const stored = await db.select().from(stockMovements).where(and(eq(stockMovements.tenantId, tenantId), eq(stockMovements.type, "shortfall"), inArray(stockMovements.itemId, plans.map((p) => p.itemId))));
  if (stored.length === 0 && plans.every((p) => p.shortfalls.length === 0)) return done;

  const inventory = await findControlAccount(tenantId, ["1200"], "Inventory");
  if (!inventory) return done;
  const mainCost = (await costAccountResolver(tenantId))(null);
  const today = todayIso();
  const open = new Map<string, boolean>();
  const isOpen = async (date: string) => {
    if (!open.has(date)) open.set(date, await isDateOpenForPosting(tenantId, date, [inventory.id]));
    return open.get(date) as boolean;
  };

  for (const plan of plans) {
    const byId = new Map(plan.events.map((e) => [e.id, e]));
    const wanted: { sourceId: string; date: string; accountId: string; projectId: string | null; cost: number }[] = [];
    for (const s of plan.shortfalls) {
      const into = byId.get(s.inId);
      const out = byId.get(s.outId);
      if (!into || !out) continue;
      // A write-off that went below zero belongs with the other stock losses; anything else whose account was not kept (an older sale) with Cost of Goods Sold.
      const accountId = out.costAccountId ?? (out.sourceType === "adjustment" ? (await getOrCreateInventoryAdjustmentAccount(tenantId)).id : mainCost);
      wanted.push({ sourceId: into.sourceId ?? into.id, date: into.date, accountId, projectId: out.costProjectId, cost: s.cost });
    }
    const have = stored.filter((m) => m.itemId === plan.itemId && m.costAccountId).map((m) => ({ sourceId: m.sourceId as string, date: m.movementDate, accountId: m.costAccountId as string, projectId: m.costProjectId, cost: -Number(m.value) }));
    for (const d of new Set([...wanted, ...have].map((x) => x.date))) await isOpen(d);
    const postings = shortfallPostings(wanted, have, (d) => open.get(d) as boolean, today);
    if (postings.length === 0) continue;

    const names = await opts.describe(postings.map((p) => ({ sourceType: plan.events.find((e) => (e.sourceId ?? e.id) === p.sourceId)?.sourceType ?? "purchase", sourceId: p.sourceId })));
    for (const p of postings) {
      const document = [...names].find(([key]) => key.endsWith(`:${p.sourceId}`))?.[1] ?? opts.reason;
      const memo = `${plan.name} sold before it was bought: cost corrected to what was paid (${document})`;
      const amount = Math.abs(p.cost);
      const entry = await postJournalEntry({
        tenantId,
        entryDate: p.date,
        sourceType: "stock_adjustment",
        // No source: the document's own edit or void must not take this back as well, the replay does it.
        referenceNumber: document,
        memo,
        createdBy: opts.userId,
        lines: [
          { accountId: p.accountId, projectId: p.projectId, ...(p.cost > 0 ? { debitAmount: amount } : { creditAmount: amount }), description: memo },
          { accountId: inventory.id, ...(p.cost > 0 ? { creditAmount: amount } : { debitAmount: amount }), description: memo },
        ],
      });
      try {
        await moveShortfall(tenantId, { date: p.date, sourceId: p.sourceId, userId: opts.userId, note: `Sold before it was bought: ${document}`, costProjectId: p.projectId }, plan.itemId, p.accountId, p.cost);
      } catch (e) {
        await reverseJournalEntry(tenantId, entry.id, opts.userId, "Rolled back: the stock value could not be corrected").catch(() => {});
        throw e;
      }
      done.set(plan.itemId, Math.round(((done.get(plan.itemId) ?? 0) + p.cost) * 100) / 100);
    }
  }
  return done;
}
