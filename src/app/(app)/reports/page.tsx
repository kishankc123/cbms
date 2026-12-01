import { can, requireTenantSession } from "@/lib/session";
import { REPORT_CATALOG } from "./report-catalog";
import { ReportsLanding } from "./reports-landing";
import { PageHeader } from "@/components/ui/page-header";
import { getTrackInventory, hasStockRecords } from "@/lib/inventory/stock";

// The module whose View each report needs, matching the check inside the report page itself. The landing page only
// lists what the person can open (each report still checks for itself: this is a convenience, not the protection).
const REPORT_MODULE: Record<string, string> = {
  "balance-sheet": "chart_of_accounts",
  "bank-book": "bank_reconciliation",
  "bank-reconciliation-report": "bank_reconciliation",
  "cash-bank-movement": "bank_reconciliation",
  "cash-book": "bank_reconciliation",
  "cash-flow": "chart_of_accounts",
  "customer-statement": "sales",
  daybook: "bank_reconciliation",
  "journal-report": "chart_of_accounts",
  ledger: "chart_of_accounts",
  "payable-ageing": "purchases",
  "payroll-summary": "payroll",
  "profit-and-loss": "chart_of_accounts",
  "purchase-by-item": "purchases",
  "quarterly-pack": "chart_of_accounts",
  "purchase-by-supplier": "purchases",
  "purchase-summary": "purchases",
  "receipts-by-mode": "bank_reconciliation",
  "receivable-ageing": "sales",
  "salary-payable": "payroll",
  "sales-by-customer": "sales",
  "sales-by-item": "sales",
  "sales-by-mode": "sales",
  "sales-summary": "sales",
  "slow-moving-stock": "inventory",
  "stock-summary": "inventory",
  "supplier-statement": "purchases",
  "transaction-register": "chart_of_accounts",
  "trial-balance": "chart_of_accounts",
};

// Reports made of salary amounts also need "See salary amounts".
const SALARY_REPORTS = ["payroll-summary", "salary-payable"];

export default async function ReportsPage() {
  const session = await requireTenantSession();
  // With Track COGS off and nothing ever held in stock, the stock reports would only be empty.
  const noStockReports = !(await getTrackInventory(session.tenantId)) && !(await hasStockRecords(session.tenantId));
  const catalog = noStockReports ? REPORT_CATALOG.filter((c) => c.name !== "Inventory").map((c) => ({ ...c, reports: c.reports.filter((r) => r.href !== "/reports/purchase-by-item") })) : REPORT_CATALOG;
  const categories = catalog.map((c) => ({
    ...c,
    reports: c.reports.filter((r) => {
      const slug = r.href.split("/")[2] ?? "";
      const needs = REPORT_MODULE[slug];
      return !r.built || !needs || (can(session, needs, "view") && (!SALARY_REPORTS.includes(slug) || can(session, "payroll", "view_salary")));
    }),
  })).filter((c) => c.reports.length > 0);

  return (
    <div className="space-y-6">
      <PageHeader title="Reports" description="Every report reads from the same posted General Ledger — nothing here recalculates on its own." />
      {categories.length > 0 ? <ReportsLanding categories={categories} /> : <p className="text-sm text-gray-500">None of the reports are included in your role.</p>}
    </div>
  );
}
