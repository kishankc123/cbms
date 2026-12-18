import { cookies } from "next/headers";
import { asc, eq } from "drizzle-orm";
import { guardView } from "@/components/page-guard";
import { FiscalYearNote } from "@/components/fiscal-year-note";
import { db } from "@/db";
import { customers } from "@/db/schema";
import { todayIso } from "@/lib/calendar";
import { getActiveFiscalYear } from "@/lib/fiscal";
import { yearViewOf } from "@/lib/fiscal-view";
import { PAGE_SIZE_COOKIE } from "@/lib/paging";
import { getInvoiceNumbering, getSalesFormData } from "@/lib/sales/entry-data";
import { listInvoices } from "@/lib/sales/invoice-list";
import { parseInvoiceListQuery } from "@/lib/sales/invoice-list-query";
import { requireTenantSession } from "@/lib/session";
import { InvoicesTable } from "./invoices-table";
import { SalesEntryTabs } from "./sales-entry-tabs";
import { SalesViewTabs } from "./sales-view-tabs";

type Params = Record<string, string | string[] | undefined>;

export default async function SalesPage({ searchParams }: { searchParams: Promise<Params> }) {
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

async function invoicesView(params: Params) {
  const session = await requireTenantSession();
  const query = parseInvoiceListQuery(params, (await cookies()).get(PAGE_SIZE_COOKIE)?.value);
  // The list and its totals follow the fiscal year picked in the top bar.
  const year = yearViewOf(await getActiveFiscalYear(session.tenantId));
  const [list, customerList] = await Promise.all([
    listInvoices(session.tenantId, query, { year, calendar: session.calendar, today: todayIso() }),
    db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.tenantId, session.tenantId)).orderBy(asc(customers.name)),
  ]);
  return (
    <div className="space-y-4">
      <FiscalYearNote code={year?.code ?? null} hidden={list.hidden} one="invoice" many="invoices" />
      <InvoicesTable list={list} query={{ ...query, month: list.month, page: list.page }} customers={customerList} allYears={year === null} />
    </div>
  );
}
