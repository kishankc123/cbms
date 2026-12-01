import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, salesInvoices } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";
import { createPaymentMode, listModeOptions } from "@/lib/payment-modes";
import { createPayment, voidPayment } from "@/lib/ledger/payments-engine";
import { createSingleInvoice, voidInvoice } from "@/app/(app)/sales/actions";
import { createSalesReturn } from "@/app/(app)/return/sales/actions";
import { salesByMode } from "./sales-by-mode";
import { addUp, partsFor, unpaidOf } from "./sales-by-mode-rules";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "owner", permissions: {}, calendar: "AD" }),
  can: () => true,
}));

let org: Awaited<ReturnType<typeof createTempOrg>>;
const modes: Record<"counter" | "bank", { id: string; accountId: string }> = {} as never;
const people: Record<string, string> = {};
let laterPaymentNo = 0;

const accountId = async (code: string) => (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, code))))[0].id;
const line = (rate: number) => ({ itemId: null, description: "Goods", rate, quantity: 1, discount: 0 });
const sale = (number: string, date: string, customer: string, amount: number, paid = 0, mode: "counter" | "bank" = "counter") =>
  createSingleInvoice({ invoiceNumber: number, invoiceDate: date, customerId: customer ? people[customer] : "", billType: "zero_rated", lines: [line(amount)], payments: paid > 0 ? [{ accountId: modes[mode].accountId, modeId: modes[mode].id, amount: paid }] : [] });
const pay = async (type: "customer_payment" | "customer_advance" | "customer_refund", date: string, customer: string, amount: number, mode: "counter" | "bank") => {
  const res = await createPayment(org.tenantId, org.userId, `SBM-${++laterPaymentNo}`, {
    direction: type === "customer_refund" ? "money_out" : "money_in",
    paymentType: type,
    paymentDate: date,
    partyType: "customer",
    customerId: people[customer],
    accountId: modes[mode].accountId,
    paymentModeId: modes[mode].id,
    paymentMethod: "cash",
    amount,
    confirmDuplicate: true,
  });
  if (!("paymentId" in res)) throw new Error("not saved");
  return res.paymentId;
};

const report = () => salesByMode(org.tenantId, "2026-09-01", "2026-09-30");
/** Each invoice's parts, as [kind, label, amount], by invoice number. */
const shown = async (basis: "today" | "sale" = "today") => {
  const r = await report();
  return Object.fromEntries(r.invoices.map((i) => [i.number, { parts: partsFor(i, basis).map((p) => [p.kind, p.label, p.amount]), unpaid: unpaidOf(i, basis) }]));
};
/** The report's paid figure for every invoice must be the one the invoice list shows. */
const agreesWithInvoices = async () => {
  const saved = await db.select().from(salesInvoices).where(and(eq(salesInvoices.tenantId, org.tenantId), ne(salesInvoices.status, "void")));
  const r = await report();
  expect(r.invoices).toHaveLength(saved.length);
  for (const i of r.invoices) {
    const s = saved.find((x) => x.id === i.id)!;
    expect([i.number, unpaidOf(i, "today")]).toEqual([i.number, Math.round((Number(s.total) - Number(s.amountPaid)) * 100) / 100]);
  }
};

beforeAll(async () => {
  org = await createTempOrg("ZZ Sales By Mode");
  for (const [key, name, code] of [["counter", "Till Test", "1000"], ["bank", "QR Test", "1010"]] as const) {
    const id = await accountId(code);
    const made = await createPaymentMode(org.tenantId, org.userId, { name, isActive: true, accountIds: [id] });
    if (!made.ok) throw new Error(JSON.stringify(made));
    const mode = (await listModeOptions(org.tenantId)).find((m) => m.name === name)!;
    modes[key] = { id: mode.id, accountId: id };
  }
  for (const name of ["Fifo", "Ahead", "Refunded"]) [{ id: people[name] }] = await db.insert(customers).values({ tenantId: org.tenantId, name }).returning({ id: customers.id });
});
afterAll(async () => {
  await org.remove();
});

describe("sales by payment mode, from what the app saves", () => {
  it("shows a payment taken with the invoice, a later one, a return, an advance, a cash sale and a refund", async () => {
    await sale("M-1", "2026-09-01", "Fifo", 1000, 400);
    await sale("M-2", "2026-09-05", "Fifo", 500);
    await sale("M-3", "2026-09-20", "Fifo", 300);
    await pay("customer_payment", "2026-09-12", "Fifo", 700, "bank");
    await createSalesReturn({ noteNumber: "SR-1", noteDate: "2026-09-15", customerId: people.Fifo, lines: [{ itemId: null, description: "Back", rate: 100, quantity: 1, discount: 0 }] });

    await pay("customer_advance", "2026-09-02", "Ahead", 200, "counter");
    await sale("A-1", "2026-09-10", "Ahead", 250);

    await sale("C-1", "2026-09-11", "", 250, 250, "bank");

    await sale("R-1", "2026-09-03", "Refunded", 100, 100);
    // The return is not zero-rated by the form, so its VAT follows the organization's rate on the day.
    await createSalesReturn({ noteNumber: "SR-2", noteDate: "2026-09-04", customerId: people.Refunded, lines: [{ itemId: null, description: "Back", rate: 40, quantity: 1, discount: 0 }] });
    await pay("customer_refund", "2026-09-04", "Refunded", 40, "counter");

    const now = await shown();
    expect(now["M-1"]).toEqual({ parts: [["money", "Till Test", 400], ["money", "QR Test", 600]], unpaid: 0 });
    expect(now["M-2"].parts[0]).toEqual(["money", "QR Test", 100]);
    expect(now["M-2"].parts[1][0]).toBe("returned");
    expect(now["A-1"]).toEqual({ parts: [["adjusted", "Advance (Till Test)", 200]], unpaid: 50 });
    expect(now["C-1"]).toEqual({ parts: [["money", "QR Test", 250]], unpaid: 0 });
    expect(now["R-1"]).toEqual({ parts: [["money", "Till Test", 100]], unpaid: 0 });
    expect((await report()).refunds).toEqual([{ mode: "Till Test", amount: 40 }]);
    await agreesWithInvoices();
  });

  it("on the day of sale: only what was taken with each invoice", async () => {
    const then = await shown("sale");
    expect(then["M-1"]).toEqual({ parts: [["money", "Till Test", 400]], unpaid: 600 });
    expect(then["A-1"]).toEqual({ parts: [], unpaid: 250 });
    const f = addUp((await report()).invoices, "sale");
    expect(f.modes).toEqual({ "Till Test": 500, "QR Test": 250 });
    expect(f.adjusted + f.returned).toBe(0);
  });

  it("filters by customer and by invoice date, keeping the same matching", async () => {
    const one = await salesByMode(org.tenantId, "2026-09-05", "2026-09-30", people.Fifo);
    expect(one.invoices.map((i) => i.number)).toEqual(["M-2", "M-3"]);
    expect(one.invoices[0].parts[0]).toMatchObject({ label: "QR Test", amount: 100 });
    expect(one.refunds).toEqual([]);
  });

  it("follows a voided payment and a voided invoice", async () => {
    const extra = await pay("customer_payment", "2026-09-21", "Fifo", 150, "counter");
    await agreesWithInvoices();
    await voidPayment(org.tenantId, extra, org.userId, "entered by mistake");
    await agreesWithInvoices();
    expect(JSON.stringify((await shown())["M-3"].parts)).not.toContain("Till Test");

    const form = new FormData();
    form.set("invoiceId", (await report()).invoices.find((i) => i.number === "C-1")!.id);
    await voidInvoice(form);
    expect((await report()).invoices.map((i) => i.number)).not.toContain("C-1");
    await agreesWithInvoices();
  });
});
