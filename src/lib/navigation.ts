import { DASHBOARD_TABS, hasPermission, PERMISSION_CATALOG, reportKey, type Permissions } from "@/lib/permissions";
import type { NavIconKey } from "@/components/shell/icons";

// The side menu and who sees what in it. The sidebar, the role screen's "This person's menu" and the first page after signing in all read it from
// here, so they always agree. It only decides what is shown: every page and action still checks for itself.

export type NavEntry = { href: string; label: string; icon: NavIconKey; children?: { href: string; label: string }[] };

const NAV: NavEntry[] = [
  { href: "/dashboard", icon: "dashboard", label: "Dashboard" },
  {
    href: "/chart-of-accounts",
    icon: "chart",
    label: "Chart of Accounts",
    children: [
      { href: "/chart-of-accounts", label: "Group" },
      { href: "/chart-of-accounts/sub-groups", label: "Sub-group" },
      { href: "/chart-of-accounts/structure", label: "Structure" },
    ],
  },
  { href: "/customers", icon: "customers", label: "Customers" },
  { href: "/sales", icon: "sales", label: "Sales" },
  {
    href: "/return",
    icon: "returns",
    label: "Return",
    children: [
      { href: "/return/sales", label: "Sales return" },
      { href: "/return/purchase", label: "Purchase return" },
    ],
  },
  {
    href: "/purchases",
    icon: "purchases",
    label: "Purchases",
    children: [
      { href: "/purchases/consumable", label: "Consumable purchase" },
      { href: "/purchases/stockable", label: "Stockable purchase" },
    ],
  },
  {
    href: "/suppliers",
    icon: "suppliers",
    label: "Suppliers",
    children: [
      { href: "/suppliers", label: "Suppliers" },
      { href: "/suppliers/reconcile", label: "Reconcile statements" },
    ],
  },
  {
    href: "/expenses",
    icon: "expenses",
    label: "Expenses",
    children: [
      { href: "/expenses", label: "One-off Expenses" },
      { href: "/expenses/recurring", label: "Recurring Expenses" },
    ],
  },
  // Only while the organization has turned project accounting on (Settings > General).
  { href: "/projects", icon: "projects", label: "Projects" },
  {
    href: "/payments",
    icon: "payments",
    label: "Payments",
    children: [
      { href: "/payments/money-in", label: "Money In" },
      { href: "/payments/money-out", label: "Money Out" },
      { href: "/payments/cheques", label: "Issued Cheques" },
      { href: "/payments/cheques-received", label: "Received Cheques" },
      { href: "/payments/inter-transfer", label: "Inter-Transfer" },
    ],
  },
  {
    href: "/inventory",
    icon: "inventory",
    label: "Inventory",
    children: [
      { href: "/inventory/items", label: "Product" },
      { href: "/inventory/services", label: "Services" },
      { href: "/inventory/saas", label: "SaaS" },
      { href: "/inventory/other", label: "Other" },
    ],
  },
  {
    href: "/assets",
    icon: "assets",
    label: "Assets",
    children: [
      { href: "/assets", label: "Asset list" },
      { href: "/assets/depreciation", label: "Depreciation" },
      { href: "/assets/transactions", label: "Purchase / Sell asset" },
      { href: "/assets/tax-depreciation", label: "Tax depreciation" },
      { href: "/assets/setup", label: "Setup" },
    ],
  },
  {
    href: "/payroll",
    icon: "payroll",
    label: "Payroll",
    children: [
      { href: "/payroll", label: "Overview" },
      { href: "/payroll/employees", label: "Employees" },
      { href: "/payroll/attendance", label: "Attendance" },
      { href: "/payroll/structure", label: "Salary structure" },
      { href: "/payroll/incentives", label: "Performance incentives" },
      { href: "/payroll/project-allocation", label: "Project allocation" },
      { href: "/payroll/salary-sheet", label: "Payroll processing" },
      { href: "/payroll/contributions", label: "Contributions" },
      { href: "/payroll/tax", label: "Tax configuration" },
      { href: "/payroll/reports", label: "Reports" },
      { href: "/payroll/setup", label: "Settings" },
    ],
  },
  {
    href: "/bank-reconciliation",
    icon: "bank",
    label: "Bank Reconciliation",
    children: [
      { href: "/bank-reconciliation", label: "Home" },
      { href: "/bank-reconciliation/setup", label: "Bank accounts" },
      { href: "/reports/bank-reconciliation-report", label: "Reports" },
    ],
  },
  {
    href: "/compliance",
    icon: "compliance",
    label: "Compliance",
    children: [
      { href: "/compliance", label: "Overview" },
      { href: "/compliance/company", label: "Company Details" },
      { href: "/compliance/ownership", label: "Ownership & Capital" },
      { href: "/compliance/tax", label: "Tax Compliance" },
      { href: "/compliance/penalties", label: "Fines & Penalties" },
      { href: "/compliance/statutory", label: "Statutory Compliance" },
      { href: "/compliance/catch-up", label: "Compliance Checklist" },
      { href: "/compliance/calendar", label: "Compliance Calendar" },
      { href: "/compliance/history", label: "Compliance History" },
    ],
  },
  {
    href: "/audit",
    icon: "audit",
    label: "Audit",
    children: [
      { href: "/audit", label: "Overview" },
      { href: "/audit/rules", label: "Rules & Policies" },
      { href: "/audit/exceptions", label: "Exception Centre" },
      { href: "/audit/periods", label: "Period Locking" },
      { href: "/audit/audit-trail", label: "Audit Trail" },
    ],
  },
  { href: "/journal", icon: "journal", label: "Journal Entries" },
  {
    href: "/reports",
    icon: "reports",
    label: "Reports",
    // One child today — Financial Reports, covering everything actually built (P&L, Balance Sheet, Trial
    // Balance, Ledger) via the /reports landing page. As the other categories in the spec get built
    // (Sales & Receivables, Inventory, Payroll, ...), add one child per category here the same way
    // Inventory and Compliance already do — this dropdown is where that growth happens.
    children: [
      { href: "/reports/daybook", label: "Daybook" },
      { href: "/reports", label: "Financial Reports" },
    ],
  },
  {
    href: "/settings",
    icon: "settings",
    label: "Settings",
    children: [
      { href: "/settings/company", label: "Company details" },
      { href: "/settings/general", label: "General" },
      { href: "/settings/fiscal-years", label: "Fiscal years" },
      { href: "/settings/opening-balances", label: "Opening balances" },
      { href: "/settings/users", label: "Users" },
      { href: "/settings/roles", label: "Roles" },
      { href: "/settings/payment-modes", label: "Payment modes" },
    ],
  },
];

// Which permission's View each sidebar entry needs (children inherit their parent's unless listed); a list needs every one of them. "admin" means Owner
// or Administrator only, "reports" any one report, and "dashboard" any one of its tabs (/dashboard sends a person on to the first tab they have).
const NAV_ACCESS: Record<string, string | string[]> = {
  ...Object.fromEntries(DASHBOARD_TABS.map((t) => [t.href, t.key])),
  "/dashboard": "dashboard",
  "/chart-of-accounts": "chart_of_accounts",
  "/customers": "sales",
  "/sales": "sales",
  "/return/sales": "sales",
  "/return/purchase": "purchases",
  "/purchases": "purchases",
  "/suppliers": "suppliers",
  "/suppliers/reconcile": "supplier_reconcile",
  "/expenses": "expenses",
  "/expenses/recurring": "recurring_expenses",
  "/projects": "projects",
  "/payments": "payments",
  "/inventory": "inventory",
  "/assets": "assets",
  "/payroll": "payroll",
  "/bank-reconciliation": "bank_reconciliation",
  // Under Bank Reconciliation, so it needs that module as well as the report's own tick.
  "/reports/bank-reconciliation-report": ["bank_reconciliation", reportKey("bank-reconciliation-report")],
  "/reports": "reports",
  "/reports/daybook": reportKey("daybook"),
  "/compliance": "compliance",
  "/dashboard/compliance": "compliance",
  "/audit": "audit",
  "/journal": "chart_of_accounts",
  "/settings": "settings",
  "/settings/users": "admin",
  "/settings/roles": "admin",
  "/settings/payment-modes": "admin",
};

const REPORT_KEYS = PERMISSION_CATALOG.filter((m) => m.section === "reports").map((m) => m.key);

type Who = { role: string; permissions: Permissions };

/** The dashboard tabs this person may open, in order. Compliance is not among them: it comes with its own module. */
export const dashboardTabs = (who: Who) => DASHBOARD_TABS.filter((t) => hasPermission(who.role, who.permissions, t.key, "view"));

function passes(who: Who, access: string | string[] | undefined): boolean {
  if (!access) return true;
  if (Array.isArray(access)) return access.every((a) => passes(who, a));
  if (access === "admin") return who.role === "owner" || who.role === "admin";
  if (access === "dashboard") return dashboardTabs(who).length > 0;
  if (access === "reports") return REPORT_KEYS.some((k) => hasPermission(who.role, who.permissions, k, "view"));
  return hasPermission(who.role, who.permissions, access, "view");
}

/** Whether this person can open a page, from its address: used to show a plain name instead of a link that would only be refused. */
export function canOpenHref(who: Who, href: string): boolean {
  const path = href.split(/[?#]/)[0];
  const report = path.match(/^\/reports\/([^/]+)/);
  if (report) return passes(who, reportKey(report[1]));
  for (let p = path; p; p = p.slice(0, p.lastIndexOf("/"))) if (NAV_ACCESS[p]) return passes(who, NAV_ACCESS[p]);
  return true;
}

/** Only what this person may open: a group with no visible children disappears with them. */
export function visibleNav(who: Who, { trackInventory, projectsOn }: { trackInventory: boolean; projectsOn: boolean }): NavEntry[] {
  return NAV.filter((item) => projectsOn || item.href !== "/projects")
    // The Payroll > Project allocation page exists only while the organization uses projects.
    .map((item) => (projectsOn || !item.children ? item : { ...item, children: item.children.filter((c) => c.href !== "/payroll/project-allocation") }))
    .map((original) => {
      // With Track COGS off no stock is kept, so the Inventory menu is just the list of items. Purchases look the same either way.
      const item = !trackInventory && original.href === "/inventory" ? { ...original, label: "Items" } : original;
      const own = NAV_ACCESS[item.href];
      if (!item.children) return passes(who, own) ? item : null;
      const children = item.children.filter((c) => passes(who, NAV_ACCESS[c.href] ?? own));
      if (children.length === 0) return null;
      // The parent itself has no page of its own to open when it is only a group, so its own access is the children's.
      return { ...item, children };
    })
    .filter((x): x is NavEntry => x !== null);
}

/** The first page of the menu: where someone without the Dashboard starts. Null when they can open nothing. */
export function firstPage(items: NavEntry[]): string | null {
  const first = items.find((i) => i.href !== "/dashboard");
  return first ? first.children?.[0].href ?? first.href : null;
}
