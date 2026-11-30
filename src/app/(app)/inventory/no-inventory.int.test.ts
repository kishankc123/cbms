import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, inventorySettings, items, journalEntries, journalLines, purchaseBills, salesInvoices, stockMovements, vendors } from "@/db/schema";
import { todayIso } from "@/lib/calendar";
import { createTempOrg } from "@/test/temp-org";

// An organization that does not keep stock: sales and sales returns leave stock and cost of goods sold alone, and nothing that needs stock goes through.
let org: Awaited<ReturnType<typeof createTempOrg>>;

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "owner", permissions: {}, calendar: "AD" }),
  can: () => true,
}));

const { createItem } = await import("./items/actions");
const { adjustStock } = await import("./stock/actions");
const { createPurchaseInvoice, updatePurchaseInvoice, voidBill } = await import("../purchases/actions");
const { createSingleInvoice, updateSingleInvoice, voidInvoice } = await import("../sales/actions");
const { getTrackCogsSummary, updateTrackInventory } = await import("../settings/actions");
const { createSalesReturn } = await import("../return/sales/actions");
const { createPurchaseReturn } = await import("../return/purchase/actions");

vi.setConfig({ testTimeout: 300_000 });

const acct = async (code: string) => (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, code))))[0];
async function balance(code: string) {
  const a = await acct(code);
  const rows = await db
    .select({ d: journalLines.debitAmount, c: journalLines.creditAmount })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
    .where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalLines.accountId, a.id)));
  return Math.round(rows.reduce((s, r) => s + Number(r.d) - Number(r.c), 0) * 100) / 100 + 0;
}
const stock = async (id: string) => Number((await db.select().from(items).where(eq(items.id, id)))[0].stockQuantity);
const movements = async () => (await db.select().from(stockMovements).where(eq(stockMovements.tenantId, org.tenantId))).length;
const track = (value: boolean) => db.insert(inventorySettings).values({ tenantId: org.tenantId, trackInventory: value }).onConflictDoUpdate({ target: inventorySettings.tenantId, set: { trackInventory: value } });
const line = (itemId: string, rate: number, quantity: number) => ({ itemId, description: "x", rate, quantity, discount: 0 });
const fd = (id: string) => Object.assign(new FormData(), { get: () => id }) as unknown as FormData;

const typedLine = (description: string, rate: number, quantity: number) => ({ itemId: null, description, rate, quantity, discount: 0 });
const bill = async (number: string) => (await db.select().from(purchaseBills).where(and(eq(purchaseBills.tenantId, org.tenantId), eq(purchaseBills.billNumber, number))))[0];
const invoice = async (number: string) => (await db.select().from(salesInvoices).where(and(eq(salesInvoices.tenantId, org.tenantId), eq(salesInvoices.invoiceNumber, number))))[0];

let vendorId: string;
let customerId: string;
let widget: string;

beforeAll(async () => {
  org = await createTempOrg("ZZ No inventory");
  vendorId = (await db.insert(vendors).values({ tenantId: org.tenantId, name: "Supplier" }).returning())[0].id;
  customerId = (await db.insert(customers).values({ tenantId: org.tenantId, name: "Customer" }).returning())[0].id;
  widget = (await createItem({ name: "Widget", purchasePrice: 0, sellingPrice: 0, unitId: "", categoryId: "" })).id;
});
afterAll(async () => {
  await org.remove();
});

describe("selling without keeping stock", () => {
  let earlySale: string;

  it("while stock is kept, a purchase and a sale work as always (the starting point)", async () => {
    await createPurchaseInvoice({ invoiceNumber: "P-1", invoiceDate: "2026-09-01", vendorId, billType: "no_bill", lines: [line(widget, 50, 10)], payments: [] });
    await createSingleInvoice({ invoiceNumber: "S-1", invoiceDate: "2026-09-02", customerId, lines: [line(widget, 100, 2)], payments: [] });
    earlySale = (await db.select().from(salesInvoices).where(and(eq(salesInvoices.tenantId, org.tenantId), eq(salesInvoices.invoiceNumber, "S-1"))))[0].id;
    expect(await stock(widget)).toBe(8);
    expect(await balance("5000")).toBe(100); // 2 units at 50
  });

  it("a sale beyond the stock on hand goes through, and moves no stock and posts no cost of goods sold", async () => {
    await track(false);
    const before = { moves: await movements(), cogs: await balance("5000"), inventory: await balance("1200") };
    await createSingleInvoice({ invoiceNumber: "S-2", invoiceDate: "2026-09-03", customerId, lines: [line(widget, 100, 25)], payments: [] }); // only 8 on hand
    expect(await movements()).toBe(before.moves);
    expect(await stock(widget)).toBe(8);
    expect(await balance("5000")).toBe(before.cogs);
    expect(await balance("1200")).toBe(before.inventory);
    expect(await balance("4000")).toBe(-(200 + 2500)); // the revenue is still booked
  });

  it("a sales return moves no stock and credits no cost of goods sold", async () => {
    const cogs = await balance("5000");
    const moves = await movements();
    await createSalesReturn({ noteNumber: "DN-1", noteDate: "2026-09-04", customerId, lines: [line(widget, 100, 3)] });
    expect(await movements()).toBe(moves);
    expect(await balance("5000")).toBe(cogs);
  });

  it("new records can't be linked to stock: a purchase or return naming items, and a stock adjustment", async () => {
    await expect(createPurchaseInvoice({ invoiceNumber: "P-2", invoiceDate: "2026-09-05", vendorId, billType: "no_bill", lines: [line(widget, 50, 5)], payments: [] })).rejects.toThrow(/typed as text/);
    await expect(createPurchaseReturn({ noteNumber: "CN-1", noteDate: "2026-09-05", vendorId, withVat: false, lines: [line(widget, 50, 1)] })).rejects.toThrow(/typed as text/);
    await expect(adjustStock({ itemId: widget, quantityChange: 5, unitCost: 50, date: "2026-09-05", reason: "count" })).rejects.toThrow(/Track COGS is turned off/);
  });

  it("editing a sale made while stock was kept keeps its stock and its cost of goods sold", async () => {
    await updateSingleInvoice({ invoiceId: earlySale, invoiceNumber: "S-1", invoiceDate: "2026-09-02", customerId, lines: [line(widget, 100, 3)], payments: [] });
    expect(await stock(widget)).toBe(7);
    expect(await balance("5000")).toBe(150);
  });

  it("a sale made while stock was kept can still be voided: its stock comes back and its cost is reversed", async () => {
    const f = fd(earlySale);
    await voidInvoice(f);
    expect(await stock(widget)).toBe(10);
    expect(await balance("5000")).toBe(0);
  });

  it("a purchase made with items is still edited with items, and the stock follows", async () => {
    const p1 = await bill("P-1");
    await updatePurchaseInvoice({ billId: p1.id, invoiceNumber: "P-1", invoiceDate: "2026-09-01", vendorId, billType: "no_bill", lines: [line(widget, 50, 12)], payments: [] });
    expect(await stock(widget)).toBe(12);
    expect(await balance("1200")).toBe(600);
  });

  it("a typed stockable purchase goes to Purchases without touching stock, and so does a typed return of it", async () => {
    const moves = await movements();
    await createPurchaseInvoice({ invoiceNumber: "T-1", invoiceDate: "2026-09-05", vendorId, billType: "no_bill", lines: [typedLine("Cartons", 30, 10)], payments: [] });
    expect((await bill("T-1")).purchaseType).toBe("credit");
    expect(await balance("5050")).toBe(300);
    await createPurchaseReturn({ noteNumber: "CN-2", noteDate: "2026-09-05", vendorId, withVat: false, lines: [typedLine("Cartons", 30, 2)] });
    expect(await balance("5050")).toBe(240);
    expect(await balance("1200")).toBe(600);
    expect(await movements()).toBe(moves);
  });

  it("old stock items can still be sent back to the supplier or returned by the customer", async () => {
    await createPurchaseReturn({ noteNumber: "CN-3", noteDate: "2026-09-06", vendorId, withVat: false, oldStock: true, lines: [line(widget, 50, 2)] });
    expect([await stock(widget), await balance("1200")]).toEqual([10, 500]);
    await createSalesReturn({ noteNumber: "DN-2", noteDate: "2026-09-06", customerId, oldStock: true, lines: [line(widget, 100, 1)] });
    expect([await stock(widget), await balance("1200"), await balance("5000")]).toEqual([11, 550, -50]);
  });

  it("with Track COGS back on, records saved while it was off still move no stock when edited", async () => {
    await track(true);
    const moves = await movements();
    const typed = await bill("T-1");
    await updatePurchaseInvoice({ billId: typed.id, invoiceNumber: "T-1", invoiceDate: "2026-09-05", vendorId, billType: "no_bill", lines: [{ ...typedLine("Cartons", 30, 11), categoryId: typed.lineItems?.[0]?.categoryId }], payments: [] });
    expect(await balance("5050")).toBe(270);
    // 25 units, far more than is in stock: it never took any
    await updateSingleInvoice({ invoiceId: (await invoice("S-2")).id, invoiceNumber: "S-2", invoiceDate: "2026-09-03", customerId, lines: [line(widget, 110, 25)], payments: [] });
    expect(await movements()).toBe(moves);
    expect(await stock(widget)).toBe(11);
  });

  it("turning tracking back on restores the stock rules: a sale beyond the stock is refused again", async () => {
    await track(true);
    await expect(createSingleInvoice({ invoiceNumber: "S-3", invoiceDate: "2026-09-06", customerId, lines: [line(widget, 100, 50)], payments: [] })).rejects.toThrow(/in stock/);
  });

  it("turning it off can move the Inventory balance to cost in one voucher, leaving stock and the ledger at nil", async () => {
    expect(await getTrackCogsSummary()).toMatchObject({ itemPurchases: 1, pendingPurchases: 0, inventoryBalance: 550 });
    await expect(updateTrackInventory({ track: false, moveStockToCostOn: "2026-09-01" })).rejects.toThrow(/or a later one/);
    const purchases = await balance("5050");
    await updateTrackInventory({ track: false, moveStockToCostOn: todayIso() });
    expect([await balance("1200"), await balance("5050"), await stock(widget)]).toEqual([0, purchases + 550, 0]);
    // the goods are gone from stock, so the bill that brought them in can't take them out again
    await expect(voidBill(fd((await bill("P-1")).id))).rejects.toThrow(/would drop to|sold or returned/);
  });
});
