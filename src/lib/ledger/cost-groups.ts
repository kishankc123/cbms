import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts } from "@/db/schema";
import { findControlAccount } from "./control-accounts";
import { getOrCreatePurchasesAccount, getPurchaseCategories, PURCHASES_CODE } from "./purchases-accounts";

// The groups an organization makes under Cost of Goods Sold (Liquor, Beer, ...). One set for everything that is bought: a consumable purchase goes to
// its group at once, and so does a stockable one with Track COGS off; with it on the goods wait in Inventory and reach the item's group when sold.

export type CostGroup = { id: string; code: string; name: string };

/** The active groups under Cost of Goods Sold, to choose from. Empty until some are made in the Chart of Accounts. */
export async function getCostGroups(tenantId: string): Promise<CostGroup[]> {
  const root = await findControlAccount(tenantId, ["5000"], "Cost of Goods Sold");
  if (!root) return [];
  return db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(and(eq(accounts.tenantId, tenantId), eq(accounts.parentAccountId, root.id), eq(accounts.isActive, true)))
    .orderBy(asc(accounts.code));
}

export type PurchaseGroups = { choices: CostGroup[]; all: CostGroup[] };

/**
 * Where a stockable purchase typed as text can be booked: the Cost of Goods Sold groups, and any sub-accounts an organization already has under
 * Purchases. The Purchases account itself is a choice only while there is no group at all. `all` adds it anyway, for what is already booked to it.
 */
export async function getPurchaseGroups(tenantId: string): Promise<PurchaseGroups> {
  const [groups, purchases] = await Promise.all([getCostGroups(tenantId), getPurchaseCategories(tenantId)]);
  const root = purchases.filter((p) => p.code === PURCHASES_CODE);
  const choices = [...groups, ...purchases.filter((p) => p.code !== PURCHASES_CODE)];
  return { choices: choices.length > 0 ? choices : root, all: [...choices, ...root] };
}

/** The same, making the Purchases account when an organization has nowhere else to book what it buys. */
export async function ensurePurchaseGroups(tenantId: string): Promise<PurchaseGroups> {
  const found = await getPurchaseGroups(tenantId);
  if (found.choices.length > 0) return found;
  await getOrCreatePurchasesAccount(tenantId);
  return getPurchaseGroups(tenantId);
}

/** Each typed line with the group it is booked to. A line that names none takes the only choice there is; with several, one has to be picked. */
export async function withPurchaseGroup<T extends { categoryId?: string | null }>(tenantId: string, lines: T[]): Promise<(T & { categoryId: string })[]> {
  const { choices, all } = await ensurePurchaseGroups(tenantId);
  const allowed = new Set(all.map((g) => g.id));
  return lines.map((l) => {
    const categoryId = l.categoryId || (choices.length === 1 ? choices[0].id : "");
    if (!categoryId) throw new Error("Choose the purchase group of every line");
    if (!allowed.has(categoryId)) throw new Error("Choose a valid purchase category");
    return { ...l, categoryId };
  });
}

/**
 * Gives a function from an item's own group to the account its cost is posted to: the group while it is an active one under Cost of Goods Sold,
 * otherwise Cost of Goods Sold itself, so switching a group off never stops a sale.
 */
export async function costAccountResolver(tenantId: string): Promise<(cogsAccountId: string | null) => string> {
  const root = await findControlAccount(tenantId, ["5000"], "Cost of Goods Sold");
  if (!root) throw new Error("No Cost of Goods Sold account found — add one to the Chart of Accounts first");
  const active = new Set((await getCostGroups(tenantId)).map((g) => g.id));
  return (id) => (id && active.has(id) ? id : root.id);
}
