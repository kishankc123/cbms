import { guardView } from "@/components/page-guard";
import { and, eq, asc, desc } from "drizzle-orm";
import { db } from "@/db";
import { getCurrentTaxRate } from "@/lib/compliance/tax-rates";
import { paymentModesByBill } from "@/lib/purchases/bill-payment-modes";
import { vendors, purchaseBills } from "@/db/schema";
import { requireTenantSession } from "@/lib/session";
import { getCostGroups } from "@/lib/ledger/cost-groups";
import { PageHeader } from "@/components/ui/page-header";
import { getCashBankAccounts } from "@/lib/ledger/cash-bank-accounts";
import { getCogsSubGroups } from "@/lib/ledger/control-accounts";
import { getSupplierBalances } from "@/lib/ledger/supplier-balances";
import { getPurchaseCategories } from "@/lib/ledger/purchases-accounts";
import { getStockItemNames } from "@/lib/inventory/stock";
import { getActiveFiscalYear } from "@/lib/fiscal";
import { splitByYear, yearViewOf } from "@/lib/fiscal-view";
import { FiscalYearNote } from "@/components/fiscal-year-note";
import { ConsumablePurchaseTabs } from "../consumable-purchase-tabs";

// "Consumable purchase" was previously labeled "Cash purchase" — purchaseType stays "cash" internally; only the
// user-facing name changed. A bill can be paid in full, in part or not at all; any balance is owed to the supplier.
export default async function ConsumablePurchasePage() {
  const denied = await guardView("purchases");
  if (denied) return denied;
  const session = await requireTenantSession();

  const [vendorList, billList, categoryAccounts, cashBankAccounts, vatRate, vendorBalances, purchaseCategories, everyGroup, stockItemNames] = await Promise.all([
    db.select().from(vendors).where(eq(vendors.tenantId, session.tenantId)).orderBy(asc(vendors.name)),
    db
      .select()
      .from(purchaseBills)
      .where(and(eq(purchaseBills.tenantId, session.tenantId), eq(purchaseBills.purchaseType, "cash")))
      .orderBy(desc(purchaseBills.billDate)),
    getCostGroups(session.tenantId),
    getCashBankAccounts(session.tenantId),
    getCurrentTaxRate(session.tenantId, "vat"),
    getSupplierBalances(session.tenantId),
    getPurchaseCategories(session.tenantId),
    // Editing also offers groups switched off since, as a bill may be booked to one.
    getCogsSubGroups(session.tenantId),
    getStockItemNames(session.tenantId),
  ]);

  // The list and its totals follow the fiscal year picked in the top bar.
  const year = yearViewOf(await getActiveFiscalYear(session.tenantId));
  const shown = splitByYear(billList, (b) => b.billDate, year);
  const paymentModes = await paymentModesByBill(session.tenantId, shown.rows.map((b) => b.id));

  return (
    <div>
      <PageHeader title="Consumable purchase" description="Record operating purchases and settlement details." />

      <ConsumablePurchaseTabs
        vendors={vendorList}
        bills={shown.rows}
        yearNote={<FiscalYearNote key="year" code={year?.code ?? null} hidden={shown.hidden} one="purchase" many="purchases" />}
        paymentModes={paymentModes}
        categoryAccounts={categoryAccounts}
        editCategoryAccounts={[...everyGroup, ...purchaseCategories]}
        cashBankAccounts={cashBankAccounts}
        vendorBalances={vendorBalances}
        vatRate={vatRate}
        stockItemNames={stockItemNames}
      />
    </div>
  );
}
