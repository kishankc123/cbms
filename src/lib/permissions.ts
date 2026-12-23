// The single list of what can be allowed or denied, module by module. The role screen draws its permission matrix from
// this list, and `can(session, module, action)` checks against it, so a module or action that is enforced somewhere in the
// code is exactly one that appears here (and nothing appears here that no check enforces).

export type PermissionAction = "view" | "create" | "edit" | "void" | "delete";
/**
 * A special permission inside a module, beyond the five actions: something more sensitive than the module as a whole that a role may
 * be given or kept back (for example seeing what people are paid). It sits in the same permission record under its own key, and a
 * role saved before it existed follows the module's View, so nobody loses access when one is added.
 */
export type ExtraPermission = "view_salary";
export const PERMISSION_ACTIONS: PermissionAction[] = ["view", "create", "edit", "void", "delete"];
export const ACTION_LABEL: Record<PermissionAction, string> = { view: "View", create: "Create", edit: "Edit", void: "Void", delete: "Delete" };

export type PermissionModule = {
  key: string;
  label: string;
  description: string;
  actions: PermissionAction[];
  /** The module of the role screen it sits in, when that module opens up into several screens (see PERMISSION_SECTIONS). Alone in its own when left out. */
  section?: string;
  /** A heading inside the section (the kinds of report). */
  group?: string;
  /**
   * For a screen that used to be allowed by a wider module: a role saved before the screen had its own tick follows that module, so splitting a module
   * never changes what anybody can do.
   */
  follows?: string;
  /** For a role saved before the screen had its own tick: an older tick, no longer offered, that also had to be on. A role that never recorded it had it. */
  retiredTick?: string;
  /** Another permission this one is no use without: it is refused until that one is ticked too. */
  alsoNeeds?: { module: string; action: PermissionAction | ExtraPermission; label: string };
  /** The screen it is reached from, whose View comes with it. */
  opensFrom?: string;
  /** What an action means in this module, where "Void" and "Delete" need saying. */
  help?: Partial<Record<PermissionAction, string>>;
  /** Special permissions of this module, shown under its name in the role screen. Each needs View. */
  extras?: { key: ExtraPermission; label: string; help: string; /** Whether the standard Staff role starts with it. */ staffDefault: boolean }[];
};

/** The key of a report's own permission, from the last part of its address (/reports/<slug>). */
export const reportKey = (slug: string) => `report:${slug}`;

// Every report: its address, its name, and the module that allowed it before reports had their own ticks.
const REPORTS: { group: string; follows: string; salary?: boolean; reports: [slug: string, label: string][] }[] = [
  { group: "Daily", follows: "bank_reconciliation", reports: [["daybook", "Daybook"]] },
  {
    group: "Financial statements",
    follows: "chart_of_accounts",
    reports: [
      ["profit-and-loss", "Profit & Loss"],
      ["balance-sheet", "Balance Sheet"],
      ["cash-flow", "Cash Flow Statement"],
      ["cash-flow-by-account", "Cash Flow by Account"],
      ["trial-balance", "Trial Balance"],
      ["quarterly-pack", "Quarterly pack"],
    ],
  },
  { group: "Ledger & accounting", follows: "chart_of_accounts", reports: [["ledger", "General and Account Ledger"], ["journal-report", "Journal Report"], ["transaction-register", "Transaction Register"]] },
  {
    group: "Sales & receivables",
    follows: "sales",
    reports: [
      ["sales-summary", "Sales Summary"],
      ["sales-by-mode", "Sales by Payment Mode"],
      ["sales-by-customer", "Sales by Customer"],
      ["sales-by-item", "Sales by Item/Service"],
      ["receivable-ageing", "Receivable Ageing"],
      ["trade-receivables", "Trade Receivables"],
      ["customer-statement", "Customer Statement"],
    ],
  },
  {
    group: "Purchases & payables",
    follows: "purchases",
    reports: [
      ["purchase-summary", "Purchase Summary"],
      ["purchase-by-supplier", "Purchase by Supplier"],
      ["purchase-by-item", "Purchase by Item"],
      ["payable-ageing", "Payable Ageing"],
      ["trade-payables", "Trade Payables"],
      ["supplier-statement", "Supplier Statement"],
    ],
  },
  {
    group: "Cash & bank",
    follows: "bank_reconciliation",
    reports: [
      ["cash-book", "Cash Book"],
      ["bank-book", "Bank Book"],
      ["bank-reconciliation-report", "Bank Reconciliation Report"],
      ["cash-bank-movement", "Cash/Bank Movement"],
      ["receipts-by-mode", "Receipts & Payments by Mode"],
    ],
  },
  { group: "Inventory", follows: "inventory", reports: [["stock-summary", "Stock Summary"], ["slow-moving-stock", "Slow/Non-moving Stock"]] },
  { group: "Payroll", follows: "payroll", salary: true, reports: [["payroll-summary", "Payroll Summary"], ["salary-payable", "Salary Payable"]] },
];

const REPORT_MODULES: PermissionModule[] = REPORTS.flatMap((g) =>
  g.reports.map(([slug, label]) => ({
    key: reportKey(slug),
    label,
    description: "",
    actions: ["view"] as PermissionAction[],
    section: "reports",
    group: g.group,
    follows: g.follows,
    ...(g.salary ? { alsoNeeds: { module: "payroll", action: "view_salary" as const, label: "See salary amounts, under Payroll" } } : {}),
  }))
);

/**
 * The dashboard's tabs, in the order they are shown. They used to share one Dashboard tick, and also needed Chart of Accounts. (The Compliance tab is not
 * here: it comes with the Compliance module.)
 */
export const DASHBOARD_TABS = [
  { key: "dashboard:overview", href: "/dashboard", label: "Overview", description: "Revenue, purchases, expenses and net profit" },
  { key: "dashboard:cash_flow", href: "/dashboard/cash-flow", label: "Cash flow", description: "Money in and out, and cash and bank balances" },
  { key: "dashboard:upcoming", href: "/dashboard/upcoming", label: "Upcoming", description: "Who owes you and whom you owe, by name" },
  { key: "dashboard:forecast", href: "/dashboard/forecast", label: "Forecast", description: "Expected cash, including total salaries" },
  { key: "dashboard:planning", href: "/dashboard/planning", label: "Planning", description: "Planned spending against expected cash" },
  { key: "dashboard:cash_cycle", href: "/dashboard/cash-cycle", label: "Cash cycle", description: "Days to collect, hold stock and pay suppliers" },
] as const;

export const PERMISSION_CATALOG: PermissionModule[] = [
  ...DASHBOARD_TABS.map((t): PermissionModule => ({ key: t.key, label: t.label, description: t.description, actions: ["view"], section: "dashboard", follows: "chart_of_accounts", retiredTick: "dashboard" })),
  { key: "sales", label: "Sales & Customers", description: "Invoices, sales returns and customers", actions: ["view", "create", "edit", "void", "delete"], help: { void: "Void invoices and sales returns", delete: "Delete customers" } },
  { key: "purchases", label: "Purchases", description: "Bills and purchase returns", actions: ["view", "create", "edit", "void"], help: { void: "Void bills and purchase returns" } },
  { key: "suppliers", label: "Supplier list and ledgers", description: "The suppliers, what is owed to each and their transaction history", section: "suppliers", follows: "purchases", actions: ["view", "create", "edit", "delete"], help: { create: "Also adds a supplier from inside a purchase or expense form", delete: "Delete suppliers" } },
  { key: "supplier_reconcile", label: "Reconcile statements", description: "Check a supplier's statement against the books", section: "suppliers", follows: "purchases", actions: ["view", "create", "edit", "delete"], help: { create: "Upload a supplier's statement", edit: "Match entries and sign off", delete: "Delete a reconciliation" } },
  { key: "expenses", label: "One-off expenses", description: "Expenses entered one at a time, and the planned spending on the Dashboard", section: "expenses", actions: ["view", "create", "edit", "void"], help: { void: "Void expenses" } },
  { key: "recurring_expenses", label: "Recurring expenses", description: "Rent, subscriptions and others that repeat on a schedule", section: "expenses", follows: "expenses", actions: ["view", "create", "edit", "void"], help: { edit: "Change, pause, resume and stop them", void: "Void months already booked when the start date moves" } },
  { key: "expense_import", label: "Import from Excel", description: "Bring in many one-off expenses from a file", section: "expenses", follows: "expenses", opensFrom: "expenses", actions: ["create"] },
  { key: "payments", label: "Payments", description: "Money in, money out and transfers", actions: ["view", "create", "edit", "void"], help: { void: "Void payments and transfers" } },
  // Shown in the role screen only while the organization has project accounting turned on (Settings > General).
  { key: "projects", label: "Projects", description: "Projects, their budgets and project reports; View also lets a person assign entries to a project", actions: ["view", "create", "edit"], help: { create: "Create projects", edit: "Edit projects, and close, reopen and archive them" } },
  { key: "inventory", label: "Inventory", description: "Products, services and stock", actions: ["view", "create", "edit", "delete"], help: { delete: "Delete items, units, groups, categories and opening stock" } },
  { key: "assets", label: "Assets", description: "Fixed assets, depreciation, sales and write-offs", actions: ["view", "create", "edit", "void"], help: { edit: "Also runs monthly depreciation and records sales and write-offs", void: "Void purchases and opening assets; reverse depreciation runs and disposals" } },
  {
    key: "payroll",
    label: "Payroll",
    description: "Employees, attendance and salary sheets",
    actions: ["view", "create", "edit", "delete"],
    help: { delete: "Delete salary components and draft salary sheets" },
    extras: [{ key: "view_salary", label: "See salary amounts", help: "See and change what people are paid: salaries, salary sheets, salary components and the payroll reports", staffDefault: false }],
  },
  { key: "bank_reconciliation", label: "Bank Reconciliation", description: "Bank accounts and reconciliations", actions: ["view", "create", "edit"] },
  { key: "chart_of_accounts", label: "Chart of Accounts & Journal", description: "Accounts and manual journal entries", actions: ["view", "create", "edit", "void", "delete"], help: { edit: "Change accounts and manual journal entries", void: "Reverse journal entries", delete: "Delete accounts" } },
  { key: "compliance", label: "Compliance", description: "Tax, statutory items, calendar and penalties", actions: ["view", "create", "edit", "void", "delete"], help: { void: "Void tax charges", delete: "Delete calendar and statutory items" } },
  { key: "audit", label: "Audit", description: "Audit rules, exceptions and period locking", actions: ["view", "create", "edit", "delete"], help: { delete: "Delete audit rules" } },
  ...REPORT_MODULES,
  { key: "settings", label: "Settings", description: "Company details, numbering and fiscal years", actions: ["view", "edit"] },
];

/** The modules of the role screen that open up into several screens. Every other module is one row of its own. */
const SECTION_LABELS: Record<string, { label: string; description: string }> = {
  dashboard: { label: "Dashboard", description: "Choose which tabs this role can open; the Compliance tab comes with Compliance" },
  suppliers: { label: "Suppliers", description: "Suppliers and the checking of their statements" },
  expenses: { label: "Expenses", description: "One-off and recurring expenses, and the import" },
  reports: { label: "Reports", description: "Choose a whole group or single reports" },
};

export type PermissionSection = { key: string; label: string; description: string; screens: PermissionModule[] };

/** The modules as the role screen lists them, each with the screens inside it. Modules the organization has not switched on are left out. */
export function permissionSections(hidden: readonly string[] = []): PermissionSection[] {
  const out: PermissionSection[] = [];
  for (const m of PERMISSION_CATALOG) {
    if (hidden.includes(m.key)) continue;
    const key = m.section ?? m.key;
    const there = out.find((s) => s.key === key);
    if (there) there.screens.push(m);
    else out.push({ key, label: SECTION_LABELS[key]?.label ?? m.label, description: SECTION_LABELS[key]?.description ?? m.description, screens: [m] });
  }
  return out;
}

/** Everything that can be ticked on one screen. */
export const ticksOf = (m: PermissionModule): (PermissionAction | ExtraPermission)[] => [...m.actions, ...(m.extras ?? []).map((e) => e.key)];

/** How much of a module is ticked, in the words of the role screen. */
export function sectionAccess(section: PermissionSection, p: Permissions): { on: number; total: number; level: "none" | "limited" | "full"; label: string } {
  const total = section.screens.reduce((n, m) => n + ticksOf(m).length, 0);
  const on = section.screens.reduce((n, m) => n + ticksOf(m).filter((a) => p[m.key]?.[a]).length, 0);
  if (on === 0) return { on, total, level: "none", label: "No access" };
  if (on === total) return { on, total, level: "full", label: "Full access" };
  return { on, total, level: "limited", label: `Limited: ${on} of ${total}` };
}

export type Permissions = Record<string, Partial<Record<PermissionAction | ExtraPermission, boolean>>>;

const BY_KEY = new Map(PERMISSION_CATALOG.map((m) => [m.key, m]));
const moduleDef = (key: string) => BY_KEY.get(key);

/** Whether these ticks allow the action, for someone who is not an Owner or Administrator. */
function allows(p: Permissions, module: string, action: PermissionAction | ExtraPermission): boolean {
  const def = moduleDef(module);
  const row = p[module];
  if (def?.alsoNeeds && !allows(p, def.alsoNeeds.module, def.alsoNeeds.action)) return false;
  // A screen the role never recorded (it was saved before the screen had its own tick) follows the module that used to allow it.
  if (!row && def?.follows) {
    const retired = def.retiredTick ? p[def.retiredTick] : undefined;
    return ticksOf(def).includes(action) && (!retired || Boolean(retired.view)) && allows(p, def.follows, action);
  }
  // A special permission a role never recorded follows the module's View.
  if (row?.[action] === undefined && def?.extras?.some((e) => e.key === action)) return Boolean(row?.view);
  return Boolean(row?.[action]);
}

/**
 * Every catalog action as an explicit true/false; anything unknown is dropped, and any other action implies View. A screen the role never recorded is
 * filled in from the module it follows, so the role screen shows what the role can really do today.
 */
export function normalizePermissions(raw: Permissions | null | undefined): Permissions {
  const out: Permissions = {};
  for (const m of PERMISSION_CATALOG) {
    const recorded = raw?.[m.key];
    const have = recorded ?? {};
    const row: Partial<Record<PermissionAction | ExtraPermission, boolean>> = {};
    for (const a of m.actions) row[a] = !recorded && m.follows ? allows(raw ?? {}, m.key, a) : Boolean(have[a]);
    // A special permission that was never recorded follows the module's View, so a role saved before it existed keeps what it had.
    for (const e of m.extras ?? []) row[e.key] = have[e.key] === undefined ? Boolean(have.view) : Boolean(have[e.key]);
    if (m.actions.includes("view") && ticksOf(m).some((a) => a !== "view" && row[a])) row.view = true;
    out[m.key] = row;
  }
  for (const m of PERMISSION_CATALOG) if (m.opensFrom && Object.values(out[m.key]).some(Boolean)) out[m.opensFrom].view = true;
  return out;
}

export function fullAccessPermissions(): Permissions {
  const out: Permissions = {};
  for (const m of PERMISSION_CATALOG) out[m.key] = Object.fromEntries(ticksOf(m).map((a) => [a, true]));
  return out;
}

/** Nothing ticked at all: what a new role starts from. */
export function emptyPermissions(): Permissions {
  const out: Permissions = {};
  for (const m of PERMISSION_CATALOG) out[m.key] = Object.fromEntries(ticksOf(m).map((a) => [a, false]));
  return out;
}

export type Tick = { module: string; action: PermissionAction | ExtraPermission };

/**
 * Ticks or unticks on the role screen, with what goes along with it: any action needs View (and an import needs the list it is opened from), and taking
 * View away takes everything else on that screen with it.
 */
export function withTicks(p: Permissions, ticks: Tick[], on: boolean): Permissions {
  const out: Permissions = { ...p };
  const set = (module: string, action: PermissionAction | ExtraPermission, value: boolean) => (out[module] = { ...(out[module] ?? {}), [action]: value });
  for (const t of ticks) {
    const def = moduleDef(t.module);
    if (!def || !ticksOf(def).includes(t.action)) continue;
    set(def.key, t.action, on);
    if (on) {
      if (def.actions.includes("view")) set(def.key, "view", true);
      if (def.opensFrom) set(def.opensFrom, "view", true);
    } else if (t.action === "view") {
      for (const m of PERMISSION_CATALOG) if (m.key === def.key || m.opensFrom === def.key) for (const a of ticksOf(m)) set(m.key, a, false);
    }
  }
  return out;
}

/** Whether the role can do anything. */
export const allowsSomething = (p: Permissions) => Object.values(p).some((row) => Object.values(row).some(Boolean));

const ENTRY_MODULES = ["sales", "purchases", "expenses", "payments", "inventory"];

/** What each standard role starts with (and what "Reset to default" restores). Owner and Administrator bypass checks anyway. */
export function defaultPermissionsFor(role: "owner" | "admin" | "accountant" | "staff"): Permissions {
  if (role === "owner" || role === "admin") return fullAccessPermissions();
  const out: Permissions = {};
  for (const m of PERMISSION_CATALOG) {
    if (m.follows) continue; // filled in below, from the module it follows
    const row: Partial<Record<PermissionAction | ExtraPermission, boolean>> = {};
    for (const e of m.extras ?? []) row[e.key] = role === "staff" ? e.staffDefault : true;
    for (const a of m.actions) {
      if (role === "accountant") row[a] = m.key === "settings" ? a === "view" : true;
      else if (m.key === "projects") row[a] = a === "view"; // staff can assign entries to a project, not manage projects
      else if (ENTRY_MODULES.includes(m.key)) row[a] = a === "view" || a === "create" || a === "edit";
      else row[a] = m.key === "chart_of_accounts" && a === "view";
    }
    out[m.key] = row;
  }
  return normalizePermissions(out);
}

/** The check behind can(): Owner and Administrator always pass; everyone else needs the action ticked on their role. */
export function hasPermission(role: string, permissions: Permissions, module: string, action: PermissionAction | ExtraPermission): boolean {
  if (role === "owner" || role === "admin") return true;
  return allows(permissions, module, action);
}

export const isKnownAction = (module: string, action: PermissionAction | ExtraPermission) => Boolean(moduleDef(module)?.actions.includes(action as PermissionAction) || moduleDef(module)?.extras?.some((e) => e.key === action));

/** A plain-language count for the role list, e.g. "9 of 16 modules". Modules that are switched off for the organization are left out of both numbers. */
export function accessSummary(p: Permissions, hidden: string[] = []): string {
  const sections = permissionSections(hidden);
  const full = normalizePermissions(p);
  return `${sections.filter((s) => sectionAccess(s, full).level !== "none").length} of ${sections.length} modules`;
}

/** The module the organization has to switch on before it appears in the role screen and the menu. */
export const OPTIONAL_MODULES = ["projects"] as const;
