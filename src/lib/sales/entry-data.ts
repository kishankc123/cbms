import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { customers, items, salesInvoices, tenants } from "@/db/schema";
import { getTrackInventory } from "@/lib/inventory/stock";
import { buildInvoiceNumber } from "@/lib/invoice-number";
import { getCashBankAccounts } from "@/lib/ledger/cash-bank-accounts";
import { getCustomerBalances } from "@/lib/ledger/customer-balances";
import { nextFreeInvoiceNumber } from "./invoice-numbering";
import { salesVatRate } from "./vat";

/** What the invoice form needs to enter or change an invoice: customers with their balances, items, accounts and the VAT rate. */
export async function getSalesFormData(tenantId: string) {
  const [customerList, itemList, cashBankAccounts, customerBalances, vatRate, trackCogs] = await Promise.all([
    db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.tenantId, tenantId)).orderBy(asc(customers.name)),
    db.select({ id: items.id, name: items.name, sellingPrice: items.sellingPrice }).from(items).where(and(eq(items.tenantId, tenantId), eq(items.isActive, true))).orderBy(asc(items.name)),
    getCashBankAccounts(tenantId),
    getCustomerBalances(tenantId),
    salesVatRate(tenantId),
    getTrackInventory(tenantId),
  ]);
  return { customers: customerList, items: itemList, cashBankAccounts, customerBalances, vatRate, trackCogs };
}
export type SalesFormData = Awaited<ReturnType<typeof getSalesFormData>>;

/**
 * The next invoice number to offer. Continues the same sequence Multi-invoice draws from — the same "so far + 1" starting
 * point, skipped forward past every invoice number already on record (single or multi), so the two entry forms never hand out
 * the same number. Looks at every invoice of every year.
 */
export async function getInvoiceNumbering(tenantId: string) {
  const [taken, [tenant]] = await Promise.all([
    db.select({ n: salesInvoices.invoiceNumber }).from(salesInvoices).where(eq(salesInvoices.tenantId, tenantId)),
    db.select({ prefix: tenants.invoicePrefix, suffix: tenants.invoiceSuffix, format: tenants.invoiceNumberFormat }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
  ]);
  const format = tenant?.format ?? "prefix-number-suffix";
  const nextSequence = taken.length + 1;
  return {
    nextInvoiceNumber: nextFreeInvoiceNumber(new Set(taken.map((t) => t.n)), (n) => buildInvoiceNumber(tenant?.prefix, tenant?.suffix, n, format), nextSequence).number,
    invoiceNumbering: { prefix: tenant?.prefix ?? "", suffix: tenant?.suffix ?? "", format, nextSequence },
  };
}
