import { and, asc, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { items, purchaseBills, vendors } from "@/db/schema";
import { getCurrentTaxRate } from "@/lib/compliance/tax-rates";
import { getStockItemNames, getTrackInventory } from "@/lib/inventory/stock";
import { getCashBankAccounts } from "@/lib/ledger/cash-bank-accounts";
import { getCogsSubGroups } from "@/lib/ledger/control-accounts";
import { ensurePurchaseGroups, getCostGroups, getPurchaseGroups } from "@/lib/ledger/cost-groups";
import { getPurchaseCategories } from "@/lib/ledger/purchases-accounts";
import { getSupplierBalances } from "@/lib/ledger/supplier-balances";

// What the purchase forms need. Read when a form is opened, so the lists don't wait for it.

export const listVendorNames = (tenantId: string) => db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(eq(vendors.tenantId, tenantId)).orderBy(asc(vendors.name));

export async function getConsumableFormData(tenantId: string) {
  const [vendorList, categoryAccounts, cashBankAccounts, vatRate, vendorBalances, purchaseCategories, everyGroup, stockItemNames] = await Promise.all([
    listVendorNames(tenantId),
    getCostGroups(tenantId),
    getCashBankAccounts(tenantId),
    getCurrentTaxRate(tenantId, "vat"),
    getSupplierBalances(tenantId),
    getPurchaseCategories(tenantId),
    getCogsSubGroups(tenantId),
    getStockItemNames(tenantId),
  ]);
  return {
    vendors: vendorList,
    categoryAccounts,
    /** For editing: also groups switched off since, and the Purchases accounts, as a bill may be booked to one. */
    editCategoryAccounts: [...everyGroup, ...purchaseCategories],
    cashBankAccounts,
    vatRate,
    vendorBalances,
    /** Items whose stock is kept: a line naming one gets a note. */
    stockItemNames,
  };
}
export type ConsumableFormData = Awaited<ReturnType<typeof getConsumableFormData>>;

/** For each supplier, the group of their newest stockable bill that has one: the rule of lastGroupBySupplier, worked out by the database. */
export async function lastGroupsOfSuppliers(tenantId: string): Promise<Record<string, string>> {
  const t = purchaseBills;
  const group = sql<string | null>`jsonb_path_query_first(${t.lineItems}, '$[*].categoryId ? (@ != null && @ != "")') #>> '{}'`;
  const rows = await db
    .selectDistinctOn([t.vendorId], { vendorId: t.vendorId, group })
    .from(t)
    .where(and(eq(t.tenantId, tenantId), eq(t.purchaseType, "credit"), ne(t.status, "void"), isNotNull(t.vendorId), isNotNull(group)))
    .orderBy(t.vendorId, desc(t.billDate), desc(t.billNumber), desc(t.id));
  return Object.fromEntries(rows.map((r) => [r.vendorId!, r.group!]));
}

export async function getStockableFormData(tenantId: string) {
  const trackCogs = await getTrackInventory(tenantId);
  const [vendorList, activeItems, cashBankAccounts, vatRate, vendorBalances, groups, lastGroups] = await Promise.all([
    listVendorNames(tenantId),
    db
      .select({ id: items.id, name: items.name, purchasePrice: items.purchasePrice, purchaseVatTreatment: items.purchaseVatTreatment, cogsAccountId: items.cogsAccountId, inventoryTracking: items.inventoryTracking })
      .from(items)
      .where(and(eq(items.tenantId, tenantId), eq(items.isActive, true)))
      .orderBy(asc(items.name)),
    getCashBankAccounts(tenantId),
    getCurrentTaxRate(tenantId, "vat"),
    getSupplierBalances(tenantId),
    trackCogs ? getPurchaseGroups(tenantId) : ensurePurchaseGroups(tenantId),
    lastGroupsOfSuppliers(tenantId),
  ]);
  return {
    vendors: vendorList,
    // Only inventory-tracked items can be picked: a stock purchase receives stock, so an untracked item has nothing here to receive.
    items: activeItems.filter((i) => i.inventoryTracking),
    suggestions: activeItems,
    /** Where typed purchases are booked, and the group last used for each supplier. */
    groups,
    lastGroups,
    cashBankAccounts,
    vendorBalances,
    vatRate,
  };
}
export type StockableFormData = Awaited<ReturnType<typeof getStockableFormData>>;
