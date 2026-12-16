import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, fiscalYears, journalEntries, salesInvoices } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";
import { postJournalEntry } from "@/lib/ledger/post";
import { assertPeriodOpen } from "@/lib/compliance/period-lock";
import { createFiscalYear, deleteFiscalYear } from "./fiscal";

// The line between two fiscal years: 2082/83 ends 2026-07-16 and 2083/84 starts 2026-07-17.

let org: Awaited<ReturnType<typeof createTempOrg>>;
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "owner", permissions: {}, calendar: "AD" }),
  can: () => true,
}));
const S = await import("@/app/(app)/sales/actions");
const F = await import("@/app/(app)/settings/fiscal-years/actions");

let cashId: string;
let salesId: string;
let customerId: string;
const post = (entryDate: string) =>
  postJournalEntry({ tenantId: org.tenantId, entryDate, sourceType: "manual", createdBy: org.userId, lines: [{ accountId: cashId, debitAmount: 10 }, { accountId: salesId, creditAmount: 10 }] });
const yearOf = async (id: string) => (await db.select({ y: journalEntries.fiscalYearId }).from(journalEntries).where(eq(journalEntries.id, id)))[0].y;
const yearRow = async (code: string) => (await db.select().from(fiscalYears).where(and(eq(fiscalYears.tenantId, org.tenantId), eq(fiscalYears.code, code))))[0];

beforeAll(async () => {
  org = await createTempOrg("ZZ Fiscal Boundary");
  const acct = async (code: string) => (await db.select().from(accounts).where(and(eq(accounts.tenantId, org.tenantId), eq(accounts.code, code))))[0].id;
  cashId = await acct("1000");
  salesId = await acct("4000");
  [{ id: customerId }] = await db.insert(customers).values({ tenantId: org.tenantId, name: "Boundary Customer" }).returning({ id: customers.id });
});
afterAll(async () => {
  await org.remove();
});

describe("the fiscal year boundary", () => {
  it("gives entries posted before the year was added their year, by date, and won't delete a year that has entries", async () => {
    await db.delete(fiscalYears).where(eq(fiscalYears.tenantId, org.tenantId));
    const last = await post("2026-07-16");
    const first = await post("2026-07-17");
    expect(await yearOf(last.id)).toBeNull();

    const old = await createFiscalYear(org.tenantId, { startYear: 2082 });
    expect(old).toMatchObject({ startDate: "2025-07-17", endDate: "2026-07-16" });
    expect(await yearOf(last.id)).toBe(old.id);
    expect(await yearOf(first.id)).toBeNull();
    const next = await createFiscalYear(org.tenantId, { startYear: 2083 });
    expect(next.startDate).toBe("2026-07-17");
    expect(await yearOf(first.id)).toBe(next.id);

    // An entry without a year tag (added before this was recorded) still keeps its year from being deleted.
    await db.update(journalEntries).set({ fiscalYearId: null }).where(eq(journalEntries.id, last.id));
    await expect(deleteFiscalYear(org.tenantId, old.id)).rejects.toThrow(/Cannot delete/);
  });

  it("won't close a year that has not ended, or one after a year still open, and closes one that can be", async () => {
    const current = await yearRow("2083/84");
    await expect(F.closeFiscalYear(current.id)).rejects.toThrow(/runs until.*earlier fiscal year first: 2082\/83/);
    expect((await yearRow("2083/84")).status).toBe("open");
    await F.closeFiscalYear((await yearRow("2082/83")).id);
    expect((await yearRow("2082/83")).status).toBe("closed");
  });

  it("refuses to move an invoice into a closed year, leaving the invoice and its entry as they were", async () => {
    const base = { customerId, dueDate: "", lines: [{ itemId: null, description: "Work", quantity: 1, rate: 1000, discount: 0 }], payments: [], billType: "zero_rated" as const };
    await S.createSingleInvoice({ ...base, invoiceNumber: "B-1", invoiceDate: "2026-07-17" } as unknown as Parameters<typeof S.createSingleInvoice>[0]);
    const [inv] = await db.select().from(salesInvoices).where(eq(salesInvoices.tenantId, org.tenantId));
    await db.update(fiscalYears).set({ status: "closed" }).where(eq(fiscalYears.id, (await yearRow("2082/83")).id));

    await expect(S.updateSingleInvoice({ ...base, invoiceId: inv.id, invoiceNumber: "B-1", invoiceDate: "2026-07-16" } as unknown as Parameters<typeof S.updateSingleInvoice>[0])).rejects.toThrow(/closed/);
    const [after] = await db.select().from(salesInvoices).where(eq(salesInvoices.id, inv.id));
    expect(after.invoiceDate).toBe("2026-07-17");
    const entries = await db.select().from(journalEntries).where(and(eq(journalEntries.tenantId, org.tenantId), eq(journalEntries.sourceId, inv.id)));
    expect(entries).toHaveLength(1);
    expect(entries[0].isReversed).toBe(false);
  });

  it("closes exactly up to the last day", async () => {
    await expect(assertPeriodOpen(org.tenantId, "2026-07-16")).rejects.toThrow(/2082\/83/);
    await expect(assertPeriodOpen(org.tenantId, "2026-07-17")).resolves.toBeUndefined();
    await expect(post("2026-07-16")).rejects.toThrow(/closed/);
  });
});
