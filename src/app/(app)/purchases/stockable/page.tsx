import { guardView } from "@/components/page-guard";
import { and, eq, asc, desc } from "drizzle-orm";
import { db } from "@/db";
import { getCurrentTaxRate } from "@/lib/compliance/tax-rates";
import { paymentModesByBill } from "@/lib/purchases/bill-payment-modes";
import { vendors, purchaseBills, items } from "@/db/schema";
import { requireTenantSession } from "@/lib/session";
import { PageHeader } from "@/components/ui/page-header";
import { getCashBankAccounts } from "@/lib/ledger/cash-bank-accounts";
import { getActiveFiscalYear } from "@/lib/fiscal";
import { splitByYear, yearViewOf } from "@/lib/fiscal-view";
import { FiscalYearNote } from "@/components/fiscal-year-note";
import { StockableTabs } from "../stockable-tabs";
import { getTrackInventory } from "@/lib/inventory/stock";
import { ensurePurchaseGroups, getPurchaseGroups } from "@/lib/ledger/cost-groups";
import { lastGroupBySupplier } from "@/lib/ledger/purchase-group-rules";
import { listWaitingPurchases } from "@/lib/purchases/pending-to-groups";
import { getSupplierBalances } from "@/lib/ledger/supplier-balances";

// "Stockable purchase" reuses the same on-account (Accounts Payable) bill
// mechanics previously labeled "Credit purchase" — purchaseType stays
// "credit" internally; only the user-facing name changed. With Track COGS on,
// items purchased this way post to Inventory (an asset) since they're being
// stocked; with it off, the lines are typed and post to a purchase group
// (the groups under Cost of Goods Sold).
export default async function StockablePurchasePage() {
  const denied = await guardView("purchases");
  if (denied) return denied;
  const session = await requireTenantSession();

  const trackCogs = await getTrackInventory(session.tenantId);

  const [vendorList, billList, activeItems, cashBankAccounts, vatRate, vendorBalances, groups, waiting] = await Promise.all([
    db.select().from(vendors).where(eq(vendors.tenantId, session.tenantId)).orderBy(asc(vendors.name)),
    db
      .select()
      .from(purchaseBills)
      .where(and(eq(purchaseBills.tenantId, session.tenantId), eq(purchaseBills.purchaseType, "credit")))
      .orderBy(desc(purchaseBills.billDate)),
    db.select().from(items).where(and(eq(items.tenantId, session.tenantId), eq(items.isActive, true))).orderBy(asc(items.name)),
    getCashBankAccounts(session.tenantId),
    getCurrentTaxRate(session.tenantId, "vat"),
    getSupplierBalances(session.tenantId),
    trackCogs ? getPurchaseGroups(session.tenantId) : ensurePurchaseGroups(session.tenantId),
    // Waiting for item details is work to do whatever year is picked, so this lists them all.
    listWaitingPurchases(session.tenantId),
  ]);

  // The list and its totals follow the fiscal year picked in the top bar.
  const year = yearViewOf(await getActiveFiscalYear(session.tenantId));
  const shown = splitByYear(billList, (b) => b.billDate, year);
  const paymentModes = await paymentModesByBill(session.tenantId, shown.rows.map((b) => b.id));

  return (
    <div>
      <PageHeader title="Stockable purchase" description={trackCogs ? "Record inventory purchases and settlement details." : "Record purchases of goods and settlement details."} />

      <StockableTabs
        vendors={vendorList}
        bills={shown.rows}
        yearNote={<FiscalYearNote key="year" code={year?.code ?? null} hidden={shown.hidden} one="purchase" many="purchases" />}
        waiting={waiting}
        paymentModes={paymentModes}
        // Only inventory-tracked items can be picked: a stock purchase receives stock, so an untracked item has nothing here to receive.
        items={activeItems.filter((i) => i.inventoryTracking)}
        trackCogs={trackCogs}
        suggestions={activeItems}
        groups={groups}
        lastGroups={lastGroupBySupplier(billList)}
        cashBankAccounts={cashBankAccounts}
        vendorBalances={vendorBalances}
        vatRate={vatRate}
      />
    </div>
  );
}
