import { guardView } from "@/components/page-guard";
import { PERMISSION_CATALOG } from "@/lib/permissions";
import { requireTenantSession } from "@/lib/session";
import { canOpenHref } from "@/lib/navigation";
import { REPORT_CATALOG } from "./report-catalog";
import { ReportsLanding } from "./reports-landing";
import { PageHeader } from "@/components/ui/page-header";
import { getTrackInventory, hasStockRecords } from "@/lib/inventory/stock";

export default async function ReportsPage() {
  const denied = await guardView(...PERMISSION_CATALOG.filter((m) => m.section === "reports").map((m) => m.key));
  if (denied) return denied;
  const session = await requireTenantSession();
  // With Track COGS off and nothing ever held in stock, the stock reports would only be empty.
  const noStockReports = !(await getTrackInventory(session.tenantId)) && !(await hasStockRecords(session.tenantId));
  const catalog = noStockReports ? REPORT_CATALOG.filter((c) => c.name !== "Inventory").map((c) => ({ ...c, reports: c.reports.filter((r) => r.href !== "/reports/purchase-by-item") })) : REPORT_CATALOG;
  const categories = catalog.map((c) => ({
    ...c,
    // Only what the person can open (each report still checks for itself: this is a convenience, not the protection).
    reports: c.reports.filter((r) => !r.built || canOpenHref(session, r.href)),
  })).filter((c) => c.reports.length > 0);

  return (
    <div className="space-y-6">
      <PageHeader title="Reports" description="Every report reads from the same posted General Ledger — nothing here recalculates on its own." />
      {categories.length > 0 ? <ReportsLanding categories={categories} /> : <p className="text-sm text-gray-500">None of the reports are included in your role.</p>}
    </div>
  );
}
