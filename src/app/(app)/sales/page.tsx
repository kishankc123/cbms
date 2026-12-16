import { guardView } from "@/components/page-guard";
import { and, eq, asc, count, desc } from "drizzle-orm";
import { db } from "@/db";
import { customers, tenants, salesInvoices, items } from "@/db/schema";
import { requireTenantSession } from "@/lib/session";
import { getCashBankAccounts } from "@/lib/ledger/cash-bank-accounts";
import { getCustomerBalances } from "@/lib/ledger/customer-balances";
import { salesVatRate } from "@/lib/sales/vat";
import { paymentModesByInvoice } from "@/lib/sales/invoice-payment-modes";
import { buildInvoiceNumber } from "@/lib/invoice-number";
import { nextFreeInvoiceNumber } from "@/lib/sales/invoice-numbering";
import { getActiveFiscalYear } from "@/lib/fiscal";
import { splitByYear, yearViewOf } from "@/lib/fiscal-view";
import { FiscalYearNote } from "@/components/fiscal-year-note";
import { SalesEntryTabs } from "./sales-entry-tabs";
import { InvoicesTable } from "./invoices-table";
import { SalesViewTabs } from "./sales-view-tabs";
import { getTrackInventory } from "@/lib/inventory/stock";

export default async function SalesPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const denied = await guardView("sales");
  if (denied) return denied;
  const session = await requireTenantSession();
  const { view } = await searchParams;

  const [customerList, itemList, [tenant], cashBankAccounts, customerBalances, [{ value: existingInvoiceCount }], invoiceList] =
    await Promise.all([
      db.select().from(customers).where(eq(customers.tenantId, session.tenantId)).orderBy(asc(customers.name)),
      db.select().from(items).where(and(eq(items.tenantId, session.tenantId), eq(items.isActive, true))).orderBy(asc(items.name)),
      db.select().from(tenants).where(eq(tenants.id, session.tenantId)).limit(1),
      getCashBankAccounts(session.tenantId),
      getCustomerBalances(session.tenantId),
      db.select({ value: count() }).from(salesInvoices).where(eq(salesInvoices.tenantId, session.tenantId)),
      db.select().from(salesInvoices).where(eq(salesInvoices.tenantId, session.tenantId)).orderBy(desc(salesInvoices.invoiceDate)),
    ]);

  const vatRate = await salesVatRate(session.tenantId);
  const trackCogs = await getTrackInventory(session.tenantId);
  const customerById = Object.fromEntries(customerList.map((c) => [c.id, c]));
  // The list and its totals follow the fiscal year picked in the top bar; invoice numbering below still looks at every invoice.
  const year = yearViewOf(await getActiveFiscalYear(session.tenantId));
  const shown = splitByYear(invoiceList, (i) => i.invoiceDate, year);
  const paymentModes = await paymentModesByInvoice(session.tenantId, shown.rows.map((i) => i.id));

  // Continues the same sequence Multi-invoice draws from — the same "so far + 1" starting point, skipped
  // forward past every invoice number already on record (single or multi) so the two entry forms never hand
  // out the same number.
  const takenInvoiceNumbers = new Set(invoiceList.map((inv) => inv.invoiceNumber));
  const nextInvoiceNumber = nextFreeInvoiceNumber(
    takenInvoiceNumbers,
    (n) => buildInvoiceNumber(tenant?.invoicePrefix, tenant?.invoiceSuffix, n, tenant?.invoiceNumberFormat ?? "prefix-number-suffix"),
    existingInvoiceCount + 1
  ).number;

  return (
    <div>
      <SalesViewTabs
        initialView={view === "new" ? "new" : "invoices"}
        addNew={
          <SalesEntryTabs
            draftScope={`${session.tenantId}:${session.userId}`}
            customers={customerList}
            items={itemList}
            trackCogs={trackCogs}
            vatRate={vatRate}
            cashBankAccounts={cashBankAccounts}
            customerBalances={customerBalances}
            nextInvoiceNumber={nextInvoiceNumber}
            invoiceNumbering={{
              prefix: tenant?.invoicePrefix ?? "",
              suffix: tenant?.invoiceSuffix ?? "",
              format: tenant?.invoiceNumberFormat ?? "prefix-number-suffix",
              nextSequence: existingInvoiceCount + 1,
            }}
          />
        }
        invoices={
          <div className="space-y-4">
          <FiscalYearNote code={year?.code ?? null} hidden={shown.hidden} one="invoice" many="invoices" />
          <InvoicesTable
            invoiceList={shown.rows}
            paymentModes={paymentModes}
            customerById={customerById}
            customers={customerList}
            items={itemList}
            trackCogs={trackCogs}
            cashBankAccounts={cashBankAccounts}
            customerBalances={customerBalances}
            vatRate={vatRate}
          />
          </div>
        }
      />
    </div>
  );
}
