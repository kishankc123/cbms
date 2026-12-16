import { guardView } from "@/components/page-guard";
import { and, eq, asc, desc } from "drizzle-orm";
import { db } from "@/db";
import { getCurrentTaxRate } from "@/lib/compliance/tax-rates";
import { getPurchaseGroups } from "@/lib/ledger/cost-groups";
import { lastGroupBySupplier } from "@/lib/ledger/purchase-group-rules";
import { vendors, items, purchaseBills, purchaseReturns } from "@/db/schema";
import { requireTenantSession } from "@/lib/session";
import { PageHeader } from "@/components/ui/page-header";
import { getActiveFiscalYear } from "@/lib/fiscal";
import { splitByYear, yearViewOf } from "@/lib/fiscal-view";
import { FiscalYearNote } from "@/components/fiscal-year-note";
import { PurchaseReturnTabs } from "./purchase-return-tabs";
import { getTrackInventory, hasStockRecords } from "@/lib/inventory/stock";

export default async function PurchaseReturnPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const denied = await guardView("purchases");
  if (denied) return denied;
  const session = await requireTenantSession();
  const { view } = await searchParams;

  const [vendorList, itemList, noteList, vatRate, trackCogs, hasOldStock, products, groups, creditBills] = await Promise.all([
    db.select().from(vendors).where(eq(vendors.tenantId, session.tenantId)).orderBy(asc(vendors.name)),
    // A purchase return mirrors what could have been purchased — only inventory-tracked items ever can be.
    db.select().from(items).where(and(eq(items.tenantId, session.tenantId), eq(items.isActive, true), eq(items.inventoryTracking, true))).orderBy(asc(items.name)),
    db.select().from(purchaseReturns).where(eq(purchaseReturns.tenantId, session.tenantId)).orderBy(desc(purchaseReturns.noteDate), desc(purchaseReturns.createdAt)),
    getCurrentTaxRate(session.tenantId, "vat"),
    getTrackInventory(session.tenantId),
    hasStockRecords(session.tenantId),
    // Offered as descriptions while typing a line with Track COGS off.
    db.select().from(items).where(and(eq(items.tenantId, session.tenantId), eq(items.isActive, true))).orderBy(asc(items.name)),
    getPurchaseGroups(session.tenantId),
    db.select({ vendorId: purchaseBills.vendorId, status: purchaseBills.status, lineItems: purchaseBills.lineItems }).from(purchaseBills).where(and(eq(purchaseBills.tenantId, session.tenantId), eq(purchaseBills.purchaseType, "credit"))).orderBy(desc(purchaseBills.billDate)),
  ]);
  // The list and its totals follow the fiscal year picked in the top bar.
  const year = yearViewOf(await getActiveFiscalYear(session.tenantId));
  const shown = splitByYear(noteList, (n) => n.noteDate, year);

  return (
    <div>
      <PageHeader title="Purchase return" description="Credit notes for goods sent back to suppliers." />
      <PurchaseReturnTabs vendors={vendorList} items={itemList} trackCogs={trackCogs} hasOldStock={hasOldStock} groups={{ choices: groups.all, all: groups.all }} lastGroups={lastGroupBySupplier(creditBills)} suggestions={products} vatRate={vatRate} noteList={shown.rows} yearNote={<FiscalYearNote key="year" code={year?.code ?? null} hidden={shown.hidden} one="credit note" many="credit notes" />} initialTab={view === "new" ? "new" : "notes"} />
    </div>
  );
}
