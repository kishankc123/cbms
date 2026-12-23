import { describe, expect, it } from "vitest";
import { canOpenHref, dashboardTabs, firstPage, visibleNav } from "./navigation";
import { emptyPermissions, normalizePermissions, withTicks, type Permissions, type Tick } from "./permissions";

const org = { trackInventory: true, projectsOn: true };
const labels = (permissions: Permissions, role = "staff") => visibleNav({ role, permissions }, org).map((i) => (i.children ? `${i.label}: ${i.children.map((c) => c.label).join(", ")}` : i.label));
const ticks = (...t: Tick[]) => withTicks(emptyPermissions(), t, true);

describe("the side menu", () => {
  it("shows only the screens ticked inside a module", () => {
    expect(labels(ticks({ module: "expenses", action: "create" }, { module: "suppliers", action: "view" }, { module: "report:sales-summary", action: "view" }))).toEqual([
      "Suppliers: Suppliers",
      "Expenses: One-off Expenses",
      "Reports: Financial Reports",
    ]);
  });

  it("is unchanged for a role saved before screens had their own ticks", () => {
    const old = { purchases: { view: true }, expenses: { view: true }, bank_reconciliation: { view: true } };
    const menu = ["Return: Purchase return", "Purchases: Consumable purchase, Stockable purchase", "Suppliers: Suppliers, Reconcile statements", "Expenses: One-off Expenses, Recurring Expenses", "Bank Reconciliation: Home, Bank accounts, Reports", "Reports: Daybook, Financial Reports"];
    expect(labels(old)).toEqual(menu);
    expect(labels(normalizePermissions(old))).toEqual(menu);
  });

  it("shows the Dashboard to anyone with one of its tabs, and only those tabs", () => {
    const p = ticks({ module: "dashboard:cash_flow", action: "view" }, { module: "dashboard:upcoming", action: "view" });
    expect(labels(p)).toEqual(["Dashboard"]);
    const who = { role: "staff", permissions: p };
    expect(dashboardTabs(who).map((t) => t.href)).toEqual(["/dashboard/cash-flow", "/dashboard/upcoming"]);
    expect(canOpenHref(who, "/dashboard/upcoming?show=overdue")).toBe(true);
    expect(canOpenHref(who, "/dashboard/forecast")).toBe(false);
    expect(canOpenHref(who, "/dashboard/compliance")).toBe(false);
    expect(dashboardTabs({ role: "owner", permissions: {} })).toHaveLength(6);
  });

  it("shows an Owner everything, and users and roles only to an Owner or Administrator", () => {
    expect(labels({}, "owner").at(-1)).toContain("Roles");
    expect(labels(ticks({ module: "settings", action: "view" }))[0]).not.toContain("Roles");
  });
});

describe("where a person starts", () => {
  it("is the first page of their menu when they have no Dashboard", () => {
    expect(firstPage(visibleNav({ role: "staff", permissions: ticks({ module: "recurring_expenses", action: "view" }) }, org))).toBe("/expenses/recurring");
    expect(firstPage(visibleNav({ role: "staff", permissions: emptyPermissions() }, org))).toBeNull();
  });
});

describe("links", () => {
  it("are offered only to pages the person can open", () => {
    const who = { role: "staff", permissions: ticks({ module: "report:trial-balance", action: "view" }, { module: "suppliers", action: "view" }) };
    expect(canOpenHref(who, "/reports/trial-balance?from=2026-07-17")).toBe(true);
    expect(canOpenHref(who, "/reports/ledger?account=x")).toBe(false);
    expect(canOpenHref(who, "/reports")).toBe(true);
    expect(canOpenHref(who, "/suppliers/abc")).toBe(true);
    expect(canOpenHref(who, "/suppliers/reconcile/abc")).toBe(false);
    expect(canOpenHref(who, "/inventory/stock")).toBe(false);
  });
});
