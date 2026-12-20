import { guardView } from "@/components/page-guard";
import { FiscalYearNote } from "@/components/fiscal-year-note";
import { PageHeader } from "@/components/ui/page-header";
import { BILL_LIST, parseListQuery, type ListParams } from "@/lib/list-query";
import { getListView } from "@/lib/list-view";
import { listBills } from "@/lib/purchases/bill-list";
import { getConsumableFormData, listVendorNames } from "@/lib/purchases/form-data";
import { requireTenantSession } from "@/lib/session";
import { ConsumablePurchaseTabs } from "../consumable-purchase-tabs";

// "Consumable purchase" was previously labeled "Cash purchase" — purchaseType stays "cash" internally; only the
// user-facing name changed. A bill can be paid in full, in part or not at all; any balance is owed to the supplier.
export default async function ConsumablePurchasePage({ searchParams }: { searchParams: Promise<ListParams> }) {
  const denied = await guardView("purchases");
  if (denied) return denied;
  const params = await searchParams;
  return (
    <div>
      <PageHeader title="Consumable purchase" description="Record operating purchases and settlement details." />
      {await tabs(params)}
    </div>
  );
}

async function tabs(params: ListParams) {
  const session = await requireTenantSession();
  if (params.view === "import") return <ConsumablePurchaseTabs view="import" list={null} form={null} />;
  if (params.view === "add") return <ConsumablePurchaseTabs view="add" list={null} form={await getConsumableFormData(session.tenantId)} />;

  // The list and its totals follow the fiscal year picked in the top bar.
  const { view, yearCode, savedSize } = await getListView(session);
  const query = parseListQuery(BILL_LIST, params, savedSize);
  const [list, vendors] = await Promise.all([listBills(session.tenantId, "cash", query, view), listVendorNames(session.tenantId)]);
  return (
    <ConsumablePurchaseTabs
      view="invoices"
      list={{ list, query: { ...query, month: list.month, page: list.page }, vendors, allYears: yearCode === null }}
      yearNote={<FiscalYearNote key="year" code={yearCode} hidden={list.hidden} one="purchase" many="purchases" />}
      form={null}
    />
  );
}
