import { asc, eq } from "drizzle-orm";
import { guardView } from "@/components/page-guard";
import { FiscalYearNote } from "@/components/fiscal-year-note";
import { db } from "@/db";
import { customers } from "@/db/schema";
import { INVOICE_LIST, parseListQuery, type ListParams } from "@/lib/list-query";
import { getListView } from "@/lib/list-view";
import { getInvoiceNumbering, getSalesFormData } from "@/lib/sales/entry-data";
import { listInvoices } from "@/lib/sales/invoice-list";
import { requireTenantSession } from "@/lib/session";
import { InvoicesTable } from "./invoices-table";
import { SalesEntryTabs } from "./sales-entry-tabs";
import { SalesViewTabs } from "./sales-view-tabs";

export default async function SalesPage({ searchParams }: { searchParams: Promise<ListParams> }) {
  const denied = await guardView("sales");
  if (denied) return denied;
  const params = await searchParams;
  return params.view === "new" ? <SalesViewTabs view="new" addNew={await addNewView()} invoices={null} /> : <SalesViewTabs view="invoices" addNew={null} invoices={await invoicesView(params)} />;
}

async function addNewView() {
  const session = await requireTenantSession();
  const [form, numbering] = await Promise.all([getSalesFormData(session.tenantId), getInvoiceNumbering(session.tenantId)]);
  return <SalesEntryTabs draftScope={`${session.tenantId}:${session.userId}`} {...form} {...numbering} />;
}

async function invoicesView(params: ListParams) {
  const session = await requireTenantSession();
  // The list and its totals follow the fiscal year picked in the top bar.
  const { view, yearCode, savedSize } = await getListView(session);
  const query = parseListQuery(INVOICE_LIST, params, savedSize);
  const [list, customerList] = await Promise.all([
    listInvoices(session.tenantId, query, view),
    db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.tenantId, session.tenantId)).orderBy(asc(customers.name)),
  ]);
  return (
    <div className="space-y-4">
      <FiscalYearNote code={yearCode} hidden={list.hidden} one="invoice" many="invoices" />
      <InvoicesTable list={list} query={{ ...query, month: list.month, page: list.page }} customers={customerList} allYears={yearCode === null} />
    </div>
  );
}
