import { describe, expect, it } from "vitest";
import { DASHBOARD_TABS, PERMISSION_CATALOG, allowsSomething, emptyPermissions, isKnownAction, permissionSections, sectionAccess, withTicks, accessSummary, defaultPermissionsFor, fullAccessPermissions, hasPermission, normalizePermissions, type Permissions } from "./permissions";

const can = (s: { role: string; permissions: Permissions }, module: string, action: "view" | "create" | "edit" | "void" | "delete") => hasPermission(s.role, s.permissions, module, action);
const session = (role: string, permissions: Permissions) => ({ role, permissions });

describe("permission catalog", () => {
  it("lists every screen once, each with View (the import is reached from a list, and brings that list's View)", () => {
    const keys = PERMISSION_CATALOG.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const m of PERMISSION_CATALOG) if (!m.opensFrom) expect(m.actions).toContain("view");
  });

  it("covers the modules the app checks", () => {
    expect(permissionSections().map((s) => s.key)).toEqual(["dashboard", "sales", "purchases", "suppliers", "expenses", "payments", "projects", "inventory", "assets", "payroll", "bank_reconciliation", "chart_of_accounts", "compliance", "audit", "reports", "settings"]);
    const screens = (key: string) => permissionSections().find((s) => s.key === key)!.screens.map((m) => m.key);
    expect(screens("suppliers")).toEqual(["suppliers", "supplier_reconcile"]);
    expect(screens("expenses")).toEqual(["expenses", "recurring_expenses", "expense_import"]);
  });
});

describe("normalizing permissions", () => {
  it("fills every action explicitly and drops unknown ones", () => {
    const p = normalizePermissions({ sales: { view: true, create: true, nonsense: true } as never, ghost: { view: true } });
    expect(p.sales).toEqual({ view: true, create: true, edit: false, void: false, delete: false });
    expect(p.ghost).toBeUndefined();
    expect(p.settings).toEqual({ view: false, edit: false });
  });

  it("an action implies View", () => {
    expect(normalizePermissions({ sales: { void: true } }).sales.view).toBe(true);
  });
});

describe("standard roles", () => {
  it("Accountant can do everything except change settings", () => {
    const p = defaultPermissionsFor("accountant");
    expect(p.sales).toEqual({ view: true, create: true, edit: true, void: true, delete: true });
    expect(p.settings).toEqual({ view: true, edit: false });
  });

  it("Staff enters day-to-day work but can't void or delete, and sees nothing sensitive", () => {
    const p = defaultPermissionsFor("staff");
    expect(p.sales).toEqual({ view: true, create: true, edit: true, void: false, delete: false });
    expect(p.chart_of_accounts.view).toBe(true);
    expect(p.chart_of_accounts.create).toBe(false);
    expect(p.payroll.view).toBe(false);
    expect(p.settings.view).toBe(false);
  });

  it("a summary counts the modules with any access", () => {
    expect(accessSummary(defaultPermissionsFor("staff"))).toBe("10 of 16 modules");
    expect(accessSummary(fullAccessPermissions())).toBe("16 of 16 modules");
    // A module the organization has not switched on is left out of both numbers.
    expect(accessSummary(defaultPermissionsFor("staff"), ["projects"])).toBe("9 of 15 modules");
    expect(accessSummary(fullAccessPermissions(), ["projects"])).toBe("15 of 15 modules");
  });
});

describe("can()", () => {
  it("Owner and Administrator bypass the checks", () => {
    expect(can(session("owner", {}), "payroll", "void")).toBe(true);
    expect(can(session("admin", {}), "sales", "delete")).toBe(true);
  });

  it("everyone else follows their role's permissions, with anything not listed denied", () => {
    const custom = session("staff", { sales: { view: true, create: true } });
    expect(can(custom, "sales", "create")).toBe(true);
    expect(can(custom, "sales", "void")).toBe(false);
    expect(can(custom, "payroll", "view")).toBe(false);
  });
});

describe("special permissions (See salary amounts)", () => {
  it("sit under their module in the catalog", () => {
    expect(PERMISSION_CATALOG.find((m) => m.key === "payroll")?.extras?.map((e) => e.key)).toEqual(["view_salary"]);
  });

  it("a role saved before it existed keeps what it had: it follows the module's View", () => {
    expect(normalizePermissions({ payroll: { view: true, create: true } }).payroll).toMatchObject({ view: true, view_salary: true });
    expect(normalizePermissions({ payroll: {} }).payroll).toMatchObject({ view: false, view_salary: false });
    // and without being normalized at all
    expect(hasPermission("staff", { payroll: { view: true } }, "payroll", "view_salary")).toBe(true);
    expect(hasPermission("staff", { payroll: {} }, "payroll", "view_salary")).toBe(false);
  });

  it("can be switched off on its own, and switching it on brings View with it", () => {
    expect(normalizePermissions({ payroll: { view: true, view_salary: false } }).payroll).toMatchObject({ view: true, view_salary: false });
    expect(hasPermission("staff", { payroll: { view: true, view_salary: false } }, "payroll", "view_salary")).toBe(false);
    expect(normalizePermissions({ payroll: { view_salary: true } }).payroll.view).toBe(true);
  });

  it("is on for the standard Accountant and Administrator, off for Staff, and Owner bypasses it", () => {
    expect(defaultPermissionsFor("accountant").payroll.view_salary).toBe(true);
    expect(defaultPermissionsFor("admin").payroll.view_salary).toBe(true);
    expect(defaultPermissionsFor("staff").payroll.view_salary).toBe(false);
    expect(fullAccessPermissions().payroll.view_salary).toBe(true);
    expect(hasPermission("owner", {}, "payroll", "view_salary")).toBe(true);
  });
});

describe("screens with their own tick", () => {
  // What each screen was allowed by before it had a tick of its own.
  const before: [screen: string, module: string, actions: ("view" | "create" | "edit" | "void" | "delete")[]][] = [
    ["suppliers", "purchases", ["view", "create", "edit", "delete"]],
    ["supplier_reconcile", "purchases", ["view", "create", "edit", "delete"]],
    ["recurring_expenses", "expenses", ["view", "create", "edit", "void"]],
    ["expense_import", "expenses", ["create"]],
    ["report:daybook", "bank_reconciliation", ["view"]],
    ["report:profit-and-loss", "chart_of_accounts", ["view"]],
    ["report:sales-summary", "sales", ["view"]],
    ["report:trade-payables", "purchases", ["view"]],
    ["report:stock-summary", "inventory", ["view"]],
  ];

  it("a role saved before the split can do exactly what it could, as it is stored and once opened in the role screen", () => {
    for (const [screen, module, actions] of before) {
      for (const ticked of [[], ["view"], ["view", "create"], ["view", "create", "edit", "void", "delete"]]) {
        const old: Permissions = { [module]: Object.fromEntries(ticked.map((a) => [a, true])) };
        for (const a of actions) {
          const could = ticked.includes(a);
          expect(hasPermission("staff", old, screen, a), `${screen} ${a} with ${ticked}`).toBe(could);
          expect(hasPermission("staff", normalizePermissions(old), screen, a), `${screen} ${a} with ${ticked}, opened`).toBe(could);
        }
      }
    }
  });

  it("the dashboard's tabs: a role saved before them has them all or none, as its Dashboard tick and Chart of Accounts said", () => {
    const old: [Permissions, boolean][] = [
      [{ chart_of_accounts: { view: true } }, true], // from before the Dashboard had a tick at all
      [{ chart_of_accounts: { view: true }, dashboard: { view: true } }, true],
      [{ chart_of_accounts: { view: true }, dashboard: { view: false } }, false],
      [{ chart_of_accounts: {}, dashboard: { view: true } }, false],
      [{}, false],
    ];
    for (const [p, could] of old) {
      for (const t of DASHBOARD_TABS) {
        expect(hasPermission("staff", p, t.key, "view"), `${t.key} ${JSON.stringify(p)}`).toBe(could);
        expect(hasPermission("staff", normalizePermissions(p), t.key, "view"), `${t.key} ${JSON.stringify(p)}, opened`).toBe(could);
      }
    }
  });

  it("a dashboard tab can be given on its own, without the accounts or the other tabs", () => {
    const p = normalizePermissions(withTicks(emptyPermissions(), [{ module: "dashboard:upcoming", action: "view" }], true));
    expect(DASHBOARD_TABS.filter((t) => hasPermission("staff", p, t.key, "view")).map((t) => t.label)).toEqual(["Upcoming"]);
    expect(hasPermission("staff", p, "chart_of_accounts", "view")).toBe(false);
    expect(allowsSomething(p)).toBe(true);
    const without = normalizePermissions(withTicks(defaultPermissionsFor("staff"), [{ module: "dashboard:overview", action: "view" }], false));
    expect(hasPermission("staff", without, "dashboard:overview", "view")).toBe(false);
    expect(hasPermission("staff", without, "chart_of_accounts", "view")).toBe(true);
  });

  it("once ticked on its own, a screen no longer follows the module", () => {
    const p = normalizePermissions({ expenses: { view: true, create: true }, recurring_expenses: {}, purchases: {}, suppliers: { view: true }, supplier_reconcile: {}, "report:sales-summary": { view: true } });
    expect(hasPermission("staff", p, "expenses", "create")).toBe(true);
    expect(hasPermission("staff", p, "recurring_expenses", "view")).toBe(false);
    expect(hasPermission("staff", p, "suppliers", "view")).toBe(true);
    expect(hasPermission("staff", p, "supplier_reconcile", "view")).toBe(false);
    expect(hasPermission("staff", p, "purchases", "view")).toBe(false);
    expect(hasPermission("staff", p, "report:sales-summary", "view")).toBe(true);
    expect(hasPermission("staff", p, "report:sales-by-item", "view")).toBe(false);
    expect(hasPermission("staff", p, "sales", "view")).toBe(false);
  });

  it("salary reports need See salary amounts as well", () => {
    const report = "report:payroll-summary";
    expect(hasPermission("staff", { payroll: { view: true } }, report, "view")).toBe(true); // an old role: salaries followed View
    expect(hasPermission("staff", { payroll: { view: true, view_salary: false } }, report, "view")).toBe(false);
    expect(hasPermission("staff", normalizePermissions({ payroll: {}, [report]: { view: true } }), report, "view")).toBe(false);
    expect(hasPermission("staff", normalizePermissions({ payroll: { view_salary: true }, [report]: { view: true } }), report, "view")).toBe(true);
  });

  it("an action a screen doesn't have is never allowed, whatever the module it follows has", () => {
    expect(hasPermission("staff", { expenses: { view: true, void: true } }, "expense_import", "void")).toBe(false);
    expect(isKnownAction("report:ledger", "edit")).toBe(false);
  });
});

describe("the role screen's ticks", () => {
  it("bring View with an action, and the list with its import", () => {
    const p = withTicks(emptyPermissions(), [{ module: "expense_import", action: "create" }], true);
    expect(p.expense_import.create).toBe(true);
    expect(p.expenses.view).toBe(true);
    expect(withTicks(emptyPermissions(), [{ module: "suppliers", action: "edit" }], true).suppliers.view).toBe(true);
  });

  it("taking View away clears the rest of that screen and what is opened from it, and nothing else", () => {
    const p = withTicks(fullAccessPermissions(), [{ module: "expenses", action: "view" }], false);
    expect(Object.values(p.expenses).some(Boolean)).toBe(false);
    expect(p.expense_import.create).toBe(false);
    expect(p.recurring_expenses).toEqual({ view: true, create: true, edit: true, void: true });
  });

  it("say how much of a module is allowed", () => {
    const expenses = permissionSections().find((s) => s.key === "expenses")!;
    expect(sectionAccess(expenses, emptyPermissions()).label).toBe("No access");
    expect(sectionAccess(expenses, fullAccessPermissions()).label).toBe("Full access");
    expect(sectionAccess(expenses, withTicks(emptyPermissions(), [{ module: "expenses", action: "create" }], true)).label).toBe("Limited: 2 of 9");
  });

  it("nothing ticked is not a role", () => {
    expect(allowsSomething(normalizePermissions({}))).toBe(false);
    expect(allowsSomething(normalizePermissions({ audit: { view: true } }))).toBe(true);
  });
});
