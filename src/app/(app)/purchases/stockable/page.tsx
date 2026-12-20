import { guardView } from "@/components/page-guard";
import { FiscalYearNote } from "@/components/fiscal-year-note";
import { PageHeader } from "@/components/ui/page-header";
import { getTrackInventory } from "@/lib/inventory/stock";
import { BILL_LIST, parseListQuery, type ListParams } from "@/lib/list-query";
import { getListView } from "@/lib/list-view";
import { listBills } from "@/lib/purchases/bill-list";
import { getStockableFormData, listVendorNames } from "@/lib/purchases/form-data";
import { listWaitingPurchases } from "@/lib/purchases/pending-to-groups";
import { requireTenantSession } from "@/lib/session";
import { StockableTabs } from "../stockable-tabs";

// "Stockable purchase" reuses the same on-account (Accounts Payable) bill
// mechanics previously labeled "Credit purchase" — purchaseType stays
// "credit" internally; only the user-facing name changed. With Track COGS on,
// items purchased this way post to Inventory (an asset) since they're being
// stocked; with it off, the lines are typed and post to a purchase group
// (the groups under Cost of Goods Sold).
export default async function StockablePurchasePage({ searchParams }: { searchParams: Promise<ListParams> }) {
  const denied = await guardView("purchases");
  if (denied) return denied;
  const params = await searchParams;
  const session = await requireTenantSession();
  const tab = params.view === "single" || params.view === "multi" || params.view === "import" ? params.view : "invoices";

  const [trackCogs, waiting, form, invoices] = await Promise.all([
    getTrackInventory(session.tenantId),
    // Waiting for item details is work to do whatever year is picked, so this lists them all.
    listWaitingPurchases(session.tenantId),
    tab === "single" || tab === "multi" ? getStockableFormData(session.tenantId) : null,
    tab === "invoices" ? invoicesView(session, params) : null,
  ]);

  return (
    <div>
      <PageHeader title="Stockable purchase" description={trackCogs ? "Record inventory purchases and settlement details." : "Record purchases of goods and settlement details."} />
      <StockableTabs
        view={tab}
        list={invoices && invoices.shown}
        yearNote={invoices && <FiscalYearNote key="year" code={invoices.yearCode} hidden={invoices.shown.list.hidden} one="purchase" many="purchases" />}
        form={form}
        waiting={waiting}
        trackCogs={trackCogs}
      />
    </div>
  );
}

async function invoicesView(session: Awaited<ReturnType<typeof requireTenantSession>>, params: ListParams) {
  // The list and its totals follow the fiscal year picked in the top bar.
  const { view, yearCode, savedSize } = await getListView(session);
  const query = parseListQuery(BILL_LIST, params, savedSize);
  const [list, vendors] = await Promise.all([listBills(session.tenantId, "credit", query, view), listVendorNames(session.tenantId)]);
  return { yearCode, shown: { list, query: { ...query, month: list.month, page: list.page }, vendors, allYears: yearCode === null } };
}
