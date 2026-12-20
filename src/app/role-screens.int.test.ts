import { describe, expect, it, vi } from "vitest";
import { emptyPermissions, withTicks, type Permissions } from "@/lib/permissions";
import type { AppSession } from "@/lib/session";

// A role with only some screens of a module, calling the server actions behind the others the way a browser could: hiding a screen from the menu is not
// what keeps it closed, the action refusing is. Nobody has this organization, so nothing here can touch real data.

const NONE = "00000000-0000-0000-0000-000000000000";
let permissions: Permissions = emptyPermissions();
const session = (): AppSession => ({ userId: NONE, tenantId: NONE, role: "staff", roleName: "Expense clerk", permissions, calendar: "AD" });

vi.mock("@/lib/session", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/session")>()), requireTenantSession: async () => session() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {} }), headers: async () => new Headers() }));

const clerk = withTicks(
  emptyPermissions(),
  [
    { module: "expenses", action: "create" },
    { module: "suppliers", action: "view" },
    { module: "report:cash-book", action: "view" },
    { module: "report:customer-statement", action: "view" },
  ],
  true
);
const refused = /not permitted|don't have permission|do not have permission/i;
/** What the action said, whether it threw or returned it. */
const said = async (fn: () => Promise<unknown>) => {
  try {
    return JSON.stringify((await fn()) ?? null);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};

describe("a role with one-off expenses, the supplier list and two reports", () => {
  it("is refused recurring expenses, the import, reconciling, changing suppliers and the other reports", async () => {
    permissions = clerk;
    const recurring = await import("./(app)/expenses/recurring/actions");
    const imports = await import("./(app)/expenses/import/actions");
    const reconcile = await import("./(app)/suppliers/reconcile/actions");
    const status = await import("./(app)/suppliers/reconcile/status-actions");
    const suppliers = await import("./(app)/suppliers/actions");
    const ledger = await import("./(app)/reports/ledger-actions");
    const entries = await import("./(app)/reports/entry-actions");
    const upcoming = await import("./(app)/dashboard/upcoming/actions");
    const period = { accountId: NONE, from: "2026-07-17", to: "2026-08-16" };
    const calls: Record<string, () => Promise<unknown>> = {
      pauseRecurring: () => recurring.pauseRecurringExpense(NONE),
      stopRecurring: () => recurring.stopRecurringExpense(NONE, "2026-08-01"),
      runRecurring: () => recurring.runRecurringExpensesEngine(),
      importTemplate: () => imports.downloadExpenseTemplate(),
      importSetup: () => imports.getExpenseImportSetup(),
      signOff: () => reconcile.signOffAction({ reconId: NONE }),
      deleteReconciliation: () => reconcile.deleteReconciliationAction({ reconId: NONE }),
      statementRows: () => status.getStatementRowsAction({ reconId: NONE }),
      addSupplier: () => suppliers.createSupplier(new FormData()),
      editSupplier: () => suppliers.updateSupplier(new FormData()),
      deleteSupplier: () => suppliers.deleteSupplier(new FormData()),
      ledger: () => ledger.getLedgerLines({ book: "ledger", ...period }, { showReversed: false, offset: 0 }),
      bankBook: () => ledger.getLedgerLines({ book: "bank", ...period }, { showReversed: false, offset: 0 }),
      anyEntry: () => entries.getReportEntry(NONE, "ledger"),
      supplierEntry: () => entries.getReportEntry(NONE, "purchases"),
      upcoming: () => upcoming.loadPartyDocuments({ side: "going", key: "x", bucket: null }),
    };
    for (const [name, call] of Object.entries(calls)) expect(await said(call), name).toMatch(refused);
  });

  it("is let through to its own: what stops these is the empty organization, not the role", async () => {
    permissions = clerk;
    const suppliers = await import("./(app)/suppliers/actions");
    const ledger = await import("./(app)/reports/ledger-actions");
    const entries = await import("./(app)/reports/entry-actions");
    expect(await said(() => suppliers.getSupplierHistory(NONE))).toBe("Supplier not found");
    expect(await said(() => entries.getReportEntry(NONE, "sales"))).toBe("null");
    expect(await said(() => ledger.getLedgerLines({ book: "cash", accountId: null, from: "2026-07-17", to: "2026-08-16" }, { showReversed: false, offset: 0 }))).not.toMatch(refused);
  });
});
