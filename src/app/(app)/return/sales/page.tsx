import { guardView } from "@/components/page-guard";
import { and, eq, asc, desc } from "drizzle-orm";
import { db } from "@/db";
import { customers, items, salesReturns } from "@/db/schema";
import { requireTenantSession } from "@/lib/session";
import { PageHeader } from "@/components/ui/page-header";
import { salesVatRate } from "@/lib/sales/vat";
import { getActiveFiscalYear } from "@/lib/fiscal";
import { splitByYear, yearViewOf } from "@/lib/fiscal-view";
import { FiscalYearNote } from "@/components/fiscal-year-note";
import { SalesReturnTabs } from "./sales-return-tabs";
import { getTrackInventory, hasStockRecords } from "@/lib/inventory/stock";

export default async function SalesReturnPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const denied = await guardView("sales");
  if (denied) return denied;
  const session = await requireTenantSession();
  const { view } = await searchParams;

  const [customerList, itemList, noteList, vatRate, trackCogs, hasOldStock] = await Promise.all([
    db.select().from(customers).where(eq(customers.tenantId, session.tenantId)).orderBy(asc(customers.name)),
    db.select().from(items).where(and(eq(items.tenantId, session.tenantId), eq(items.isActive, true))).orderBy(asc(items.name)),
    db.select().from(salesReturns).where(eq(salesReturns.tenantId, session.tenantId)).orderBy(desc(salesReturns.noteDate), desc(salesReturns.createdAt)),
    salesVatRate(session.tenantId),
    getTrackInventory(session.tenantId),
    hasStockRecords(session.tenantId),
  ]);

  // The list and its totals follow the fiscal year picked in the top bar.
  const year = yearViewOf(await getActiveFiscalYear(session.tenantId));
  const shown = splitByYear(noteList, (n) => n.noteDate, year);

  return (
    <div>
      <PageHeader title="Sales return" description="Debit notes for goods returned or sales corrected." />
      <SalesReturnTabs customers={customerList} items={itemList} trackCogs={trackCogs} hasOldStock={hasOldStock} vatRate={vatRate} noteList={shown.rows} yearNote={<FiscalYearNote key="year" code={year?.code ?? null} hidden={shown.hidden} one="debit note" many="debit notes" />} initialTab={view === "new" ? "new" : "notes"} />
    </div>
  );
}
