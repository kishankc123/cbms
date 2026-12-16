import { randomUUID } from "crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { items, projectStockIssues, projects, type StockIssueLine } from "@/db/schema";
import { logAuditEvent } from "@/lib/audit";
import { assertPeriodOpen } from "@/lib/compliance/period-lock";
import { findControlAccount } from "@/lib/ledger/control-accounts";
import { postJournalEntry, reverseAllActiveEntriesForSource } from "@/lib/ledger/post";
import { assertInventoryDate, assertItemsUsable, assertStockTimeline, getTrackInventory, moveStock, unwindStock } from "@/lib/inventory/stock";
import { recalculateAfter } from "@/lib/inventory/recalc";
import { resolveProjectTag } from "./tags";

// Stock taken out of the store for a project (it becomes the project's cost, at the average cost on the day) and unused stock put back. Only with Track COGS on:
// without it there is no stock to move, and a purchase carries its project instead.

const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export type StockIssueInput = {
  projectId: string;
  date: string;
  direction: "issue" | "return";
  note?: string | null;
  lines: { itemId: string; quantity: number; /** A return only: what each unit is worth going back (the average cost if left out). */ unitCost?: number | null }[];
};

export type StockIssueRow = {
  id: string;
  number: string;
  date: string;
  direction: "issue" | "return";
  projectId: string;
  projectName: string;
  note: string | null;
  lines: StockIssueLine[];
  total: number;
  status: "posted" | "void";
};

/** How much of each item is out on a project now: issued less returned, from the documents still standing. */
export async function netIssuedByItem(tenantId: string, projectId: string, excludeId?: string): Promise<Map<string, number>> {
  const docs = await db.select().from(projectStockIssues).where(and(eq(projectStockIssues.tenantId, tenantId), eq(projectStockIssues.projectId, projectId), eq(projectStockIssues.status, "posted")));
  const net = new Map<string, number>();
  for (const d of docs) {
    if (d.id === excludeId) continue;
    for (const l of d.lines) net.set(l.itemId, round3((net.get(l.itemId) ?? 0) + (d.direction === "issue" ? l.quantity : -l.quantity)));
  }
  return net;
}

async function nextNumber(tenantId: string): Promise<string> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(projectStockIssues).where(eq(projectStockIssues.tenantId, tenantId));
  let n = (row?.n ?? 0) + 1;
  for (;;) {
    const candidate = `PSI-${String(n).padStart(4, "0")}`;
    const [taken] = await db.select({ id: projectStockIssues.id }).from(projectStockIssues).where(and(eq(projectStockIssues.tenantId, tenantId), eq(projectStockIssues.issueNumber, candidate))).limit(1);
    if (!taken) return candidate;
    n++;
  }
}

/** Posts a stock issue (Dr Cost of Goods Sold on the project, Cr Inventory) or a return of unused stock (the reverse). */
export async function postStockIssue(tenantId: string, userId: string, input: StockIssueInput): Promise<{ id: string; number: string }> {
  if (!(await getTrackInventory(tenantId))) throw new Error("Stock for projects needs Track COGS. Turn it on in Settings > General, or record the project on the purchase itself.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("Enter a valid date");
  const lines = input.lines.filter((l) => l.itemId && l.quantity > 0).map((l) => ({ ...l, quantity: round3(l.quantity) }));
  if (lines.length === 0) throw new Error("Add at least one item with a quantity");
  if (new Set(lines.map((l) => l.itemId)).size !== lines.length) throw new Error("An item appears twice. Put its full quantity on one line.");
  await resolveProjectTag(tenantId, input.projectId);
  await assertItemsUsable(tenantId, lines, { requireItem: true });
  await assertInventoryDate(tenantId, input.date, lines);
  await assertPeriodOpen(tenantId, input.date);

  const out = input.direction === "issue";
  if (!out) {
    // Only what is out on this project can come back.
    const net = await netIssuedByItem(tenantId, input.projectId);
    for (const l of lines) {
      if (l.quantity > (net.get(l.itemId) ?? 0) + 0.0005) {
        const [it] = await db.select({ name: items.name }).from(items).where(and(eq(items.id, l.itemId), eq(items.tenantId, tenantId))).limit(1);
        throw new Error(`Only ${net.get(l.itemId) ?? 0} of ${it?.name ?? "that item"} is out on this project, so ${l.quantity} can't come back.`);
      }
    }
  } else {
    await assertStockTimeline(tenantId, { add: lines.map((l) => ({ itemId: l.itemId, date: input.date, quantity: -l.quantity })) });
  }

  const inventory = await findControlAccount(tenantId, ["1200"], "Inventory");
  if (!inventory) throw new Error("No Inventory account found — add one to the Chart of Accounts first");
  const [project] = await db.select({ name: projects.name }).from(projects).where(and(eq(projects.id, input.projectId), eq(projects.tenantId, tenantId))).limit(1);

  const number = await nextNumber(tenantId);
  const sourceId = randomUUID();
  const ctx = { date: input.date, sourceType: "adjustment", sourceId, userId, note: `${out ? "Issued to" : "Returned from"} project ${project?.name ?? ""}`.trim() };
  const moved: StockIssueLine[] = [];
  let total = 0;
  const costs = new Map<string, number>();
  try {
    for (const l of lines) {
      const res = await moveStock(tenantId, { ...ctx, type: "adjustment", costed: true, costProjectId: input.projectId }, [out ? { itemId: l.itemId, quantity: -l.quantity } : { itemId: l.itemId, quantity: l.quantity, ...(l.unitCost != null ? { value: round2(l.quantity * l.unitCost) } : {}) }], { allowNegative: !out });
      const value = Math.abs(res.value);
      total = round2(total + value);
      for (const [account, amount] of res.costs) costs.set(account, round2((costs.get(account) ?? 0) + amount));
      moved.push({ itemId: l.itemId, quantity: l.quantity, cost: value });
    }
    if (total > 0) {
      await postJournalEntry({
        tenantId,
        entryDate: input.date,
        sourceType: "stock_adjustment",
        sourceId,
        referenceNumber: number,
        memo: `${out ? "Stock issued to" : "Stock returned from"} project ${project?.name ?? ""}`.trim(),
        createdBy: userId,
        projectId: input.projectId,
        lines: [
          ...[...costs].filter(([, amount]) => amount > 0).map(([accountId, amount]) => ({ accountId, ...(out ? { debitAmount: amount } : { creditAmount: amount }), description: `${out ? "Issued to" : "Returned from"} project ${number}` })),
          { accountId: inventory.id, ...(out ? { creditAmount: total } : { debitAmount: total }), description: `${out ? "Issued to" : "Returned from"} project ${number}` },
        ],
      });
    }
    await db.insert(projectStockIssues).values({ id: sourceId, tenantId, projectId: input.projectId, issueNumber: number, issueDate: input.date, direction: input.direction, note: input.note?.trim() || null, lines: moved, total: total.toFixed(2), createdBy: userId });
  } catch (e) {
    await unwindStock(tenantId, ctx, { allowNegative: true }).catch(() => {});
    await reverseAllActiveEntriesForSource(tenantId, sourceId, userId, "Rolled back — stock issue could not be saved").catch(() => {});
    throw e;
  }
  await recalculateAfter(tenantId, lines.map((l) => l.itemId), userId, `${number} ${out ? "issued to" : "returned from"} project`);
  await logAuditEvent({ tenantId, userId, action: out ? "project_stock_issued" : "project_stock_returned", entityType: "project", entityId: input.projectId, after: { number, total } });
  return { id: sourceId, number };
}

/** Cancels an issue or a return: the stock goes back the way it was and the cost comes off the project. */
export async function voidStockIssue(tenantId: string, userId: string, id: string, reason: string): Promise<void> {
  const [doc] = await db.select().from(projectStockIssues).where(and(eq(projectStockIssues.id, id), eq(projectStockIssues.tenantId, tenantId))).limit(1);
  if (!doc) throw new Error("Document not found");
  if (doc.status === "void") throw new Error("This document is already cancelled");
  await assertPeriodOpen(tenantId, doc.issueDate);
  if (doc.direction === "issue") {
    // Cancelling an issue must not leave more returned than was ever issued.
    const others = await netIssuedByItem(tenantId, doc.projectId, doc.id);
    for (const l of doc.lines) {
      if ((others.get(l.itemId) ?? 0) < -0.0005) throw new Error("Some of this stock has already been returned from the project. Cancel that return first.");
    }
  }
  await unwindStock(tenantId, { date: doc.issueDate, sourceType: "adjustment", sourceId: doc.id, userId });
  await reverseAllActiveEntriesForSource(tenantId, doc.id, userId, reason || `Cancelled ${doc.issueNumber}`);
  await db.update(projectStockIssues).set({ status: "void" }).where(and(eq(projectStockIssues.id, doc.id), eq(projectStockIssues.tenantId, tenantId)));
  await recalculateAfter(tenantId, doc.lines.map((l) => l.itemId), userId, `Cancelled ${doc.issueNumber}`);
  await logAuditEvent({ tenantId, userId, action: "project_stock_voided", entityType: "project", entityId: doc.projectId, after: { number: doc.issueNumber, reason } });
}

export async function listStockIssues(tenantId: string, opts: { projectId?: string; limit?: number } = {}): Promise<StockIssueRow[]> {
  const rows = await db
    .select({ d: projectStockIssues, projectName: projects.name })
    .from(projectStockIssues)
    .innerJoin(projects, eq(projects.id, projectStockIssues.projectId))
    .where(and(eq(projectStockIssues.tenantId, tenantId), opts.projectId ? eq(projectStockIssues.projectId, opts.projectId) : undefined))
    .orderBy(desc(projectStockIssues.issueDate), desc(projectStockIssues.createdAt))
    .limit(opts.limit ?? 200);
  return rows.map(({ d, projectName }) => ({ id: d.id, number: d.issueNumber, date: d.issueDate, direction: d.direction, projectId: d.projectId, projectName, note: d.note, lines: d.lines, total: Number(d.total), status: d.status }));
}

/** Names for the items on a set of documents. */
export async function itemNames(tenantId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select({ id: items.id, name: items.name }).from(items).where(and(eq(items.tenantId, tenantId), inArray(items.id, ids)));
  return new Map(rows.map((r) => [r.id, r.name]));
}
