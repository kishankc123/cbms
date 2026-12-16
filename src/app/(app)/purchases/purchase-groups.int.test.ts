import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, fiscalYears, inventorySettings, items, journalEntries, journalLines, purchaseBills, salesInvoices, tenantTaxRegistrations, vendors } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";

// One set of groups under Cost of Goods Sold for everything bought: with Track COGS on a sale posts each item's cost to its group; with it off a purchase
// goes straight to the group, and bills still waiting for item details can be moved there.
let org: Awaited<ReturnType<typeof createTempOrg>>;

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "owner", permissions: {}, calendar: "AD" }),
  can: () => true,
}));

const { createItem, updateItem } = await import("../inventory/items/actions");
const { createPurchaseInvoice, recordAmountPurchases, recordPendingPurchases, recordWaitingAsPurchases, updatePurchaseInvoice, getPurchaseInvoiceForEdit, voidBill } = await import("./actions");
const { createSingleInvoice, updateSingleInvoice, voidInvoice } = await import("../sales/actions");
const { createSalesReturn } = await import("../return/sales/actions");
const { createPurchaseReturn } = await import("../return/purchase/actions");
const { getTrackCogsSummary, updateTrackInventory } = await import("../settings/actions");
const { loadPerformance } = await import("@/lib/dashboard/performance");

vi.setConfig({ testTimeout: 300_000 });

const acct = async (code: string) => (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, code))))[0];
async function balance(code: string) {
  const a = await acct(code);
  if (!a) return 0;
  const rows = await db.select({ d: journalLines.debitAmount, c: journalLines.creditAmount }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId)).where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalLines.accountId, a.id)));
  return Math.round(rows.reduce((s, r) => s + Number(r.d) - Number(r.c), 0) * 100) / 100 + 0;
}
const costs = async () => [await balance("5000.01"), await balance("5000.02"), await balance("5000")];
const billOf = async (n: string) => (await db.select().from(purchaseBills).where(and(eq(purchaseBills.tenantId, org.tenantId), eq(purchaseBills.billNumber, n))))[0];
const saleOf = async (n: string) => (await db.select().from(salesInvoices).where(and(eq(salesInvoices.tenantId, org.tenantId), eq(salesInvoices.invoiceNumber, n))))[0];
const fd = (id: string) => Object.assign(new FormData(), { get: () => id }) as unknown as FormData;
const line = (itemId: string, rate: number, quantity: number) => ({ itemId, description: "x", rate, quantity, discount: 0 });
const typed = (categoryId: string | undefined, rate: number) => ({ itemId: null, description: "Goods", rate, quantity: 1, discount: 0, ...(categoryId ? { categoryId } : {}) });
const row = (over: Record<string, unknown>) => ({ billDate: "2026-10-05", vendorId, billNumber: "", billType: "no_bill" as const, categoryId: "", description: "", amount: 1000, discount: 0, payments: [] as { accountId: string; amount: number }[], ...over });

let vendorId: string, customerId: string, cash: string, beer: string, wine: string, lager: string, merlot: string, crisps: string;

beforeAll(async () => {
  org = await createTempOrg("ZZ Purchase groups");
  await db.insert(tenantTaxRegistrations).values({ tenantId: org.tenantId, taxTypeKey: "vat", status: "active" });
  vendorId = (await db.insert(vendors).values({ tenantId: org.tenantId, name: "Supplier" }).returning())[0].id;
  customerId = (await db.insert(customers).values({ tenantId: org.tenantId, name: "Customer" }).returning())[0].id;
  cash = (await acct("1000")).id;
  const root = await acct("5000");
  const group = async (code: string, name: string) => (await db.insert(accounts).values({ tenantId: org.tenantId, code, name, category: "expense", subCategory: "Cost of goods sold", parentAccountId: root.id }).returning())[0].id;
  beer = await group("5000.01", "Beer");
  wine = await group("5000.02", "Wine");
  const base = { purchasePrice: 0, sellingPrice: 0, unitId: "", categoryId: "" };
  lager = (await createItem({ ...base, name: "Lager", cogsAccountId: beer })).id;
  merlot = (await createItem({ ...base, name: "Merlot", cogsAccountId: wine })).id;
  crisps = (await createItem({ ...base, name: "Crisps" })).id;
});
afterAll(async () => {
  await org.remove();
});

describe("with Track COGS on", () => {
  it("an item's group must be one of the groups under Cost of Goods Sold", async () => {
    await expect(createItem({ name: "Odd", purchasePrice: 0, sellingPrice: 0, unitId: "", categoryId: "", cogsAccountId: cash })).rejects.toThrow(/groups under Cost of Goods Sold/);
  });

  it("a purchase goes to Inventory, and the sale puts each item's cost in its group", async () => {
    await createPurchaseInvoice({ invoiceNumber: "P-1", invoiceDate: "2026-09-10", vendorId, billType: "no_bill", lines: [line(lager, 10, 100), line(merlot, 20, 100), line(crisps, 5, 100)], payments: [] });
    expect([await balance("1200"), ...(await costs())]).toEqual([3500, 0, 0, 0]);
    await createSingleInvoice({ invoiceNumber: "S-1", invoiceDate: "2026-09-12", customerId, lines: [line(lager, 50, 10), line(merlot, 50, 5), line(crisps, 50, 4)], payments: [] });
    expect([await balance("1200"), ...(await costs())]).toEqual([3280, 100, 100, 20]);
  });

  it("an edit, a sales return and a void follow the same groups", async () => {
    await updateSingleInvoice({ invoiceId: (await saleOf("S-1")).id, invoiceNumber: "S-1", invoiceDate: "2026-09-12", customerId, lines: [line(lager, 50, 20), line(merlot, 50, 5), line(crisps, 50, 4)], payments: [] });
    expect(await costs()).toEqual([200, 100, 20]);
    await createSalesReturn({ noteNumber: "DN-1", noteDate: "2026-09-13", customerId, lines: [line(lager, 50, 2), line(merlot, 50, 1)] });
    expect(await costs()).toEqual([180, 80, 20]);
    await createSingleInvoice({ invoiceNumber: "S-2", invoiceDate: "2026-09-14", customerId, lines: [line(merlot, 50, 3)], payments: [] });
    expect(await costs()).toEqual([180, 140, 20]);
    await voidInvoice(fd((await saleOf("S-2")).id));
    expect(await costs()).toEqual([180, 80, 20]);
  });

  it("a backdated purchase re-costs the sale in the group it was posted to, even when the item has moved to another group since", async () => {
    await updateItem({ itemId: lager, name: "Lager", purchasePrice: 0, sellingPrice: 0, unitId: "", categoryId: "", cogsAccountId: wine });
    // 100 at 10 and 100 at 20: the average on the sale date becomes 15, for 20 sold and 2 returned
    await createPurchaseInvoice({ invoiceNumber: "P-0", invoiceDate: "2026-09-09", vendorId, billType: "no_bill", lines: [line(lager, 20, 100)], payments: [] });
    expect(await costs()).toEqual([270, 80, 20]);
    const [l] = await db.select().from(items).where(eq(items.id, lager));
    expect(await balance("1200")).toBe(Math.round((Number(l.stockValue) + 96 * 20 + 96 * 5) * 100) / 100);
    // a new sale uses the new group
    await createSingleInvoice({ invoiceNumber: "S-3", invoiceDate: "2026-09-15", customerId, lines: [line(lager, 50, 2)], payments: [] });
    expect(await costs()).toEqual([270, 110, 20]);
  });

  it("a group switched off does not stop a sale: the cost goes to Cost of Goods Sold", async () => {
    await db.update(accounts).set({ isActive: false }).where(eq(accounts.id, wine));
    await createSingleInvoice({ invoiceNumber: "S-4", invoiceDate: "2026-09-16", customerId, lines: [line(merlot, 50, 1)], payments: [] });
    expect(await costs()).toEqual([270, 110, 40]);
    await db.update(accounts).set({ isActive: true }).where(eq(accounts.id, wine));
  });
});

describe("turning Track COGS off with purchases waiting for item details", () => {
  const range = { from: "2026-10-01", to: "2026-10-31" };
  const purchasesShown = async () => (await loadPerformance(org.tenantId, range, "AD", "2026-10-31")).current.cogs;

  it("they are refused while it is on, and not counted until they are recorded", async () => {
    const r = await recordPendingPurchases({ rows: [row({ billNumber: "W-1", amount: 1000, payments: [{ accountId: cash, amount: 1000 }] }), row({ billNumber: "W-2", billType: "vat", amount: 2000, nonTaxable: 500 }), row({ billNumber: "W-OLD", billDate: "2025-08-01", amount: 700 })] });
    expect(r).toEqual({ ok: true, saved: 3 });
    expect(await balance("1210")).toBe(4200);
    await expect(recordWaitingAsPurchases({ picks: [{ billId: (await billOf("W-1")).id, categoryId: beer }] })).rejects.toThrow(/Track COGS is on/);
    await db.insert(inventorySettings).values({ tenantId: org.tenantId, trackInventory: false }).onConflictDoUpdate({ target: inventorySettings.tenantId, set: { trackInventory: false } });
    expect(await purchasesShown()).toBe(0);
  });

  it("each goes to the group picked on its own date; one in a closed year is left and listed", async () => {
    await db.insert(fiscalYears).values({ tenantId: org.tenantId, code: "OLD", startDate: "2025-07-17", endDate: "2026-07-16", status: "closed" } as never);
    const [p1, tax, cashBefore, before] = [await balance("2000"), await balance("1300"), await balance("1000"), await costs()];
    const ids = { one: (await billOf("W-1")).id, two: (await billOf("W-2")).id, old: (await billOf("W-OLD")).id };
    const r = await recordWaitingAsPurchases({ picks: [{ billId: ids.one, categoryId: beer }, { billId: ids.two, categoryId: wine }, { billId: ids.old, categoryId: beer }] });
    expect(r).toMatchObject({ moved: 2, amount: 3500, left: [{ billNumber: "W-OLD" }] });
    expect(await balance("1210")).toBe(700);
    expect(await costs()).toEqual([before[0] + 1000, before[1] + 2500, before[2]]);
    // what is owed, the VAT and the money did not move
    expect([await balance("2000"), await balance("1300"), await balance("1000")]).toEqual([p1, tax, cashBefore]);
    const two = await billOf("W-2");
    expect(two).toMatchObject({ detailsPending: false, pendingExemptAmount: "0.00", total: "2760.00" });
    expect(two.lineItems).toMatchObject([{ rate: 2000, categoryId: wine }, { rate: 500, categoryId: wine, taxTreatment: "exempt" }]);
    // the Overview counts them in October
    expect(await purchasesShown()).toBe(3500);
    // pressing it again does nothing
    expect(await recordWaitingAsPurchases({ picks: [{ billId: ids.one, categoryId: wine }] })).toMatchObject({ moved: 0, left: [] });
  });

  it("a recorded bill is edited and voided like any other, and nothing is left behind", async () => {
    const before = await costs();
    const edit = await getPurchaseInvoiceForEdit((await billOf("W-1")).id);
    expect(edit).toMatchObject({ detailsPending: false, payments: [{ accountId: cash, amount: 1000 }] });
    await updatePurchaseInvoice({ billId: edit.billId, invoiceNumber: "W-1", invoiceDate: "2026-10-05", vendorId, billType: "no_bill", lines: [{ ...edit.lineItems[0], rate: 900, categoryId: wine }], payments: [{ accountId: cash, amount: 900 }] });
    expect(await costs()).toEqual([before[0] - 1000, before[1] + 900, before[2]]);
    await voidBill(fd((await billOf("W-2")).id));
    expect(await costs()).toEqual([before[0] - 1000, before[1] + 900 - 2500, before[2]]);
    expect(await balance("1210")).toBe(700);
  });

  it("switching off in Settings records the waiting ones in one group", async () => {
    await updateTrackInventory({ track: true });
    await recordPendingPurchases({ rows: [row({ billNumber: "W-3", amount: 300 })] });
    expect(await getTrackCogsSummary()).toMatchObject({ pendingPurchases: 2, pendingAmount: 1000 });
    const before = await costs();
    await expect(updateTrackInventory({ track: false, recordPendingIn: cash })).rejects.toThrow(/purchase group/);
    const r = await updateTrackInventory({ track: false, recordPendingIn: beer });
    expect(r.left.map((l) => l.billNumber)).toEqual(["W-OLD"]);
    expect(await costs()).toEqual([before[0] + 300, before[1], before[2]]);
  });
});

describe("with Track COGS off", () => {
  it("each line or bill needs a group, and goes straight to it; a return comes off it", async () => {
    const invoice = (n: string, lines: ReturnType<typeof typed>[]) => createPurchaseInvoice({ invoiceNumber: n, invoiceDate: "2026-10-10", vendorId, billType: "no_bill", lines, payments: [] });
    await expect(invoice("T-0", [typed(undefined, 100)])).rejects.toThrow(/Choose the purchase group/);
    const before = await costs();
    await invoice("T-1", [typed(beer, 100), typed(wine, 250)]);
    expect(await recordAmountPurchases({ rows: [row({ billNumber: "T-2", amount: 400, categoryId: wine })] })).toEqual({ ok: true, saved: 1 });
    expect(await costs()).toEqual([before[0] + 100, before[1] + 650, before[2]]);
    await createPurchaseReturn({ noteNumber: "CN-1", noteDate: "2026-10-11", vendorId, withVat: false, lines: [typed(wine, 50)] });
    expect(await costs()).toEqual([before[0] + 100, before[1] + 600, before[2]]);
    expect(await balance("5050")).toBe(0);
  });
});
