import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { accountingPeriods, accounts, customers, inventorySettings, items, journalEntries, journalLines, purchaseBills, salesInvoices, vendors } from "@/db/schema";
import { todayIso } from "@/lib/calendar";
import { createTempOrg } from "@/test/temp-org";

// Selling before buying: the sale is costed at a guess, and the purchase, entered later, corrects it on its own date.
let org: Awaited<ReturnType<typeof createTempOrg>>;
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "owner", permissions: {}, calendar: "AD" }),
  can: () => true,
}));

const { createItem } = await import("@/app/(app)/inventory/items/actions");
const { createPurchaseInvoice, updatePurchaseInvoice, voidBill } = await import("@/app/(app)/purchases/actions");
const { createSingleInvoice, voidInvoice } = await import("@/app/(app)/sales/actions");
const { recalculateAll, verifyStockBalances } = await import("./recalc");

const acct = async (code: string) => (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, code))))[0];
async function linesOn(code: string) {
  const a = await acct(code);
  const rows = await db.select({ d: journalLines.debitAmount, c: journalLines.creditAmount, date: journalEntries.entryDate }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId)).where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalLines.accountId, a.id)));
  return rows.map((r) => ({ date: r.date, amount: Number(r.d) - Number(r.c) }));
}
const sum = (rows: { amount: number }[]) => Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100 + 0;
const balance = async (code: string) => sum(await linesOn(code));
const on = async (code: string, date: string) => sum((await linesOn(code)).filter((l) => l.date === date));
const bill = async (n: string) => (await db.select().from(purchaseBills).where(and(eq(purchaseBills.tenantId, org.tenantId), eq(purchaseBills.billNumber, n))))[0].id;
const sale = async (n: string) => (await db.select().from(salesInvoices).where(and(eq(salesInvoices.tenantId, org.tenantId), eq(salesInvoices.invoiceNumber, n))))[0].id;
const fd = (id: string) => Object.assign(new FormData(), { get: () => id }) as unknown as FormData;
const line = (itemId: string, rate: number, quantity: number) => ({ itemId, description: "x", rate, quantity, discount: 0 });
const buy = (invoiceNumber: string, invoiceDate: string, lines: ReturnType<typeof line>[]) => createPurchaseInvoice({ invoiceNumber, invoiceDate, vendorId, billType: "no_bill", lines, payments: [] });
const sell = (invoiceNumber: string, invoiceDate: string, lines: ReturnType<typeof line>[]) => createSingleInvoice({ invoiceNumber, invoiceDate, customerId, lines, payments: [] });
// The Inventory account always equals what the items are worth, and each item what its movements add up to.
async function inStep() {
  const all = await db.select().from(items).where(eq(items.tenantId, org.tenantId));
  expect(await balance("1200")).toBe(Math.round(all.reduce((s, i) => s + Number(i.stockValue), 0) * 100) / 100 + 0);
  expect(await verifyStockBalances(org.tenantId)).toEqual([]);
}

let vendorId: string, customerId: string, lager: string, crisps: string;

beforeAll(async () => {
  org = await createTempOrg("ZZ Shortfall");
  vendorId = (await db.insert(vendors).values({ tenantId: org.tenantId, name: "Supplier" }).returning())[0].id;
  customerId = (await db.insert(customers).values({ tenantId: org.tenantId, name: "Customer" }).returning())[0].id;
  await db.insert(inventorySettings).values({ tenantId: org.tenantId, allowNegativeStock: true }).onConflictDoUpdate({ target: inventorySettings.tenantId, set: { allowNegativeStock: true } });
  const root = await acct("5000");
  const beer = (await db.insert(accounts).values({ tenantId: org.tenantId, code: "5000.01", name: "Beer", category: "expense", subCategory: "Cost of goods sold", parentAccountId: root.id }).returning())[0].id;
  const base = { purchasePrice: 0, sellingPrice: 0, unitId: "", categoryId: "" };
  lager = (await createItem({ ...base, name: "Lager", cogsAccountId: beer })).id;
  crisps = (await createItem({ ...base, name: "Crisps" })).id;
});
afterAll(async () => {
  await org.remove();
});

describe("a purchase entered after the goods were sold", () => {
  it("corrects the cost in the item's group, on the purchase date, and leaves the rest in stock at what was paid", async () => {
    await buy("P-1", "2026-09-01", [line(lager, 50, 10)]);
    await sell("S-1", "2026-09-05", [line(lager, 90, 15), line(crisps, 20, 4)]);
    expect([await balance("5000.01"), await balance("5000"), await balance("1200")]).toEqual([750, 0, -250]);
    await buy("P-2", "2026-09-10", [line(lager, 70, 10), line(crisps, 5, 4)]);
    expect([await on("5000.01", "2026-09-05"), await on("5000.01", "2026-09-10"), await on("5000", "2026-09-10")]).toEqual([750, 100, 20]);
    expect(await balance("1200")).toBe(350);
    await inStep();
    expect((await recalculateAll(org.tenantId, { userId: org.userId, reason: "again" })).changes).toBe(0);
  });

  it("follows an edit of the purchase, and goes when the purchase is voided", async () => {
    await updatePurchaseInvoice({ billId: await bill("P-2"), invoiceNumber: "P-2", invoiceDate: "2026-09-12", vendorId, billType: "no_bill", lines: [line(lager, 60, 10)], payments: [] });
    expect([await on("5000.01", "2026-09-10"), await on("5000.01", "2026-09-12"), await balance("5000"), await balance("1200")]).toEqual([0, 50, 0, 300]);
    await inStep();
    await voidBill(fd(await bill("P-2")));
    expect([await balance("5000.01"), await balance("1200")]).toEqual([750, -250]);
    await inStep();
  });

  it("goes when the sale is voided", async () => {
    await buy("P-3", "2026-09-15", [line(lager, 80, 10)]);
    expect(await balance("5000.01")).toBe(900);
    await voidInvoice(fd(await sale("S-1")));
    expect([await balance("5000.01"), await balance("1200")]).toEqual([0, 1300]);
    await inStep();
  });

  it("is taken back today when the purchase’s month has been closed since", async () => {
    await sell("S-2", "2026-10-05", [line(lager, 90, 25)]); // 20 on hand at 65, 5 more at 65
    await buy("P-4", "2026-10-20", [line(lager, 85, 5)]);
    expect([await on("5000.01", "2026-10-20"), await balance("1200")]).toEqual([100, 0]);
    await buy("P-5", "2026-10-25", [line(crisps, 5, 10)]);
    await sell("S-3", "2026-11-02", [line(crisps, 20, 12)]);
    await buy("P-6", "2026-11-03", [line(crisps, 8, 2)]);
    expect(await on("5000", "2026-11-03")).toBe(6);
    await db.insert(accountingPeriods).values({ tenantId: org.tenantId, periodStart: "2026-10-16", periodEnd: "2026-10-31", label: "Late October", status: "closed" });
    const before = await on("5000.01", "2026-10-20");
    await voidInvoice(fd(await sale("S-2")));
    expect([before, await on("5000.01", "2026-10-20"), await on("5000.01", todayIso()), await balance("5000.01")]).toEqual([100, 100, -100, 0]);
    expect((await recalculateAll(org.tenantId, { userId: org.userId, reason: "again" })).changes).toBe(0);
    await inStep();
  });
});
