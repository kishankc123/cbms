import { and, asc, eq, gte, gt, inArray, isNull, like, lte, notInArray, or } from "drizzle-orm";
import { db } from "@/db";
import { accounts, customers, journalEntries, journalLines, paymentAllocations, payments, salesInvoices } from "@/db/schema";
import { modeAccountIds } from "@/lib/payment-modes";
import { attributeCustomer, NO_MODE, type LedgerCredit, type LedgerDebit, type Part, type ReportInvoice, type SettledInvoice } from "./sales-by-mode-rules";

const round2 = (n: number) => Math.round(n * 100) / 100;

// A query takes only so many values at once (about 65,000), so a long list of ids is looked up in parts.
const CHUNK = 5000;
const chunked = <T,>(list: T[]) => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK));
/** Adds to the list kept under a key, without copying it each time: one customer can have thousands of invoices. */
const addTo = <T,>(map: Map<string, T[]>, key: string, value: T) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

const CREDIT_LABEL: Record<string, string> = {
  advance_application: "Advance applied",
  opening_balance: "Opening balance in their favour",
  manual: "Journal entry",
};

export type SalesByMode = {
  invoices: ReportInvoice[];
  /** Money paid back to customers in the period, by mode. It is not taken off the mode columns. */
  refunds: { mode: string; amount: number }[];
};

/** The live invoices dated in the period, each with what paid it (see sales-by-mode-rules.ts for how a later payment is matched). */
export async function salesByMode(tenantId: string, from: string, to: string, customerId?: string | null): Promise<SalesByMode> {
  const live = and(eq(salesInvoices.tenantId, tenantId), notInArray(salesInvoices.status, ["void", "draft"]));
  const inPeriod = and(live, gte(salesInvoices.invoiceDate, from), lte(salesInvoices.invoiceDate, to), customerId ? eq(salesInvoices.customerId, customerId) : undefined);

  const [wanted, refundRows] = await Promise.all([
    db
      .select({ id: salesInvoices.id, number: salesInvoices.invoiceNumber, date: salesInvoices.invoiceDate, customerId: salesInvoices.customerId, total: salesInvoices.total, customer: customers.name })
      .from(salesInvoices)
      .innerJoin(customers, eq(customers.id, salesInvoices.customerId))
      .where(inPeriod)
      .orderBy(asc(salesInvoices.invoiceDate), asc(salesInvoices.invoiceNumber)),
    db
      .select({ mode: payments.paymentModeName, amount: payments.amount })
      .from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.paymentType, "customer_refund"), eq(payments.status, "posted"), gte(payments.paymentDate, from), lte(payments.paymentDate, to), customerId ? eq(payments.customerId, customerId) : undefined)),
  ]);

  const refundTotals = new Map<string, number>();
  for (const r of refundRows) refundTotals.set(r.mode ?? NO_MODE, round2((refundTotals.get(r.mode ?? NO_MODE) ?? 0) + Number(r.amount)));
  const refunds = [...refundTotals].map(([mode, amount]) => ({ mode, amount })).sort((a, b) => b.amount - a.amount);
  if (wanted.length === 0) return { invoices: [], refunds };

  const customerIds = [...new Set(wanted.map((w) => w.customerId))];
  const [all, allocations, receiptLines, parties, moneyAccounts, linked] = await Promise.all([
    // Every live invoice of these customers: what is on their ledger is spread over all of them, not only those in the period.
    db
      .select({ id: salesInvoices.id, number: salesInvoices.invoiceNumber, date: salesInvoices.invoiceDate, customerId: salesInvoices.customerId, total: salesInvoices.total, paid: salesInvoices.amountPaid })
      .from(salesInvoices)
      .where(and(live, inArray(salesInvoices.customerId, customerIds))),
    db
      .select({ invoiceId: paymentAllocations.targetId, amount: paymentAllocations.allocatedAmount, paymentId: payments.id, origin: payments.origin, mode: payments.paymentModeName, accountId: payments.accountId, date: payments.paymentDate })
      .from(paymentAllocations)
      .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
      .innerJoin(salesInvoices, eq(salesInvoices.id, paymentAllocations.targetId))
      .where(and(eq(payments.tenantId, tenantId), notInArray(payments.status, ["voided"]), eq(paymentAllocations.targetType, "sales_invoice"), eq(salesInvoices.tenantId, tenantId), inArray(salesInvoices.customerId, customerIds))),
    // The payment lines entered with the invoices of the period.
    db
      .select({ invoiceId: salesInvoices.id, accountId: journalLines.accountId, mode: journalLines.paymentModeName, amount: journalLines.debitAmount, date: journalEntries.entryDate })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
      .innerJoin(salesInvoices, eq(salesInvoices.id, journalEntries.sourceId))
      .where(and(inPeriod, eq(journalEntries.tenantId, tenantId), eq(journalEntries.sourceType, "receipt"), eq(journalEntries.isReversed, false), isNull(journalEntries.reversalOfId), gt(journalLines.debitAmount, "0")))
      .orderBy(asc(journalEntries.createdAt)),
    db.select({ id: customers.id, accountId: customers.receivableAccountId }).from(customers).where(and(eq(customers.tenantId, tenantId), inArray(customers.id, customerIds))),
    db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.tenantId, tenantId), or(eq(accounts.code, "1000"), like(accounts.code, "1000.%"), eq(accounts.code, "1010"), like(accounts.code, "1010.%")))),
    modeAccountIds(tenantId),
  ]);

  const customerOfAccount = new Map(parties.filter((p) => p.accountId).map((p) => [p.accountId!, p.id]));
  const arIds = [...customerOfAccount.keys()];

  // The rest of each customer's ledger. Entries that belong to an invoice (the sale, what was taken with it, and a move to another customer) are left out.
  const ledger = arIds.length
    ? await db
        .select({ entryId: journalEntries.id, accountId: journalLines.accountId, sourceType: journalEntries.sourceType, sourceId: journalEntries.sourceId, date: journalEntries.entryDate, createdAt: journalEntries.createdAt, debit: journalLines.debitAmount, credit: journalLines.creditAmount })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
        .leftJoin(salesInvoices, eq(salesInvoices.id, journalEntries.sourceId))
        .where(and(eq(journalEntries.tenantId, tenantId), inArray(journalLines.accountId, arIds), eq(journalEntries.isReversed, false), isNull(journalEntries.reversalOfId), isNull(salesInvoices.id)))
    : [];

  // A payment's own entry is found by the payment's pointer to it; a later change to the payment carries the payment as its source.
  const entryIds = [...new Set(ledger.map((l) => l.entryId))];
  const sourceIds = [...new Set(ledger.map((l) => l.sourceId).filter((x): x is string => Boolean(x)))];
  const findPayments = (column: typeof payments.journalEntryId | typeof payments.id, ids: string[]) =>
    db
      .select({ id: payments.id, entryId: payments.journalEntryId, type: payments.paymentType, date: payments.paymentDate, mode: payments.paymentModeName, accountId: payments.accountId })
      .from(payments)
      .where(and(eq(payments.tenantId, tenantId), inArray(column, ids)));
  const paymentRows = (await Promise.all([...chunked(entryIds).map((ids) => findPayments(payments.journalEntryId, ids)), ...chunked(sourceIds).map((ids) => findPayments(payments.id, ids))])).flat();
  const paymentByEntry = new Map(paymentRows.filter((p) => p.entryId).map((p) => [p.entryId!, p]));
  const paymentById = new Map(paymentRows.map((p) => [p.id, p]));

  const isMoney = new Set([...moneyAccounts.map((a) => a.id), ...linked]);
  const throughIds = [...new Set([...receiptLines.map((l) => l.accountId), ...allocations.map((a) => a.accountId), ...paymentRows.map((p) => p.accountId)])].filter((id) => !isMoney.has(id));
  const names = throughIds.length ? await db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(and(eq(accounts.tenantId, tenantId), inArray(accounts.id, throughIds))) : [];
  const nameOf = new Map(names.map((a) => [a.id, a.name]));
  /** Money through a cash, bank or wallet account counts under its mode; anything settled through another ledger account moved no money. */
  const how = (accountId: string, mode: string | null) => (isMoney.has(accountId) ? { kind: "money" as const, label: mode ?? NO_MODE } : { kind: "adjusted" as const, label: `Through ${nameOf.get(accountId) ?? "another account"}` });

  const own = new Map<string, Part[]>();
  const ownAllocated = new Map<string, number>();
  for (const l of receiptLines) if (!customerOfAccount.has(l.accountId)) addTo(own, l.invoiceId, { ...how(l.accountId, l.mode), amount: Number(l.amount), date: l.date, atSale: true });
  // An earlier version allocated later payments to invoices: those stay with them, and are not also counted on the ledger.
  const allocatedByPayment = new Map<string, number>();
  for (const a of allocations) {
    ownAllocated.set(a.invoiceId, round2((ownAllocated.get(a.invoiceId) ?? 0) + Number(a.amount)));
    if (a.origin === "embedded") continue;
    addTo(own, a.invoiceId, { ...how(a.accountId, a.mode), amount: Number(a.amount), date: a.date, atSale: false });
    allocatedByPayment.set(a.paymentId, round2((allocatedByPayment.get(a.paymentId) ?? 0) + Number(a.amount)));
  }

  // One figure per payment, return or entry on each customer's account (a payment and the later changes to it are one).
  type Group = { customerId: string; net: number; date: string; order: string; sourceType: string; paymentId: string | null };
  const groups = new Map<string, Group>();
  for (const l of ledger) {
    const payment = paymentByEntry.get(l.entryId) ?? (l.sourceId ? paymentById.get(l.sourceId) : undefined);
    const owner = customerOfAccount.get(l.accountId)!;
    const key = `${owner}:${payment?.id ?? (l.sourceType === "sales_return" && l.sourceId ? l.sourceId : l.entryId)}`;
    const g = groups.get(key) ?? { customerId: owner, net: 0, date: payment?.date ?? l.date, order: l.createdAt.toISOString(), sourceType: l.sourceType, paymentId: payment?.id ?? null };
    g.net = round2(g.net + Number(l.credit) - Number(l.debit));
    groups.set(key, g);
  }

  const credits = new Map<string, LedgerCredit[]>();
  const debits = new Map<string, LedgerDebit[]>();
  for (const g of groups.values()) {
    const payment = g.paymentId ? paymentById.get(g.paymentId) : undefined;
    const amount = round2(g.net - (g.paymentId ? (allocatedByPayment.get(g.paymentId) ?? 0) : 0));
    if (amount > 0.004) {
      const what = g.sourceType === "sales_return" ? { kind: "returned" as const, label: "Sales return" } : payment ? how(payment.accountId, payment.mode) : { kind: "adjusted" as const, label: CREDIT_LABEL[g.sourceType] ?? "Other entry" };
      addTo(credits, g.customerId, { date: g.date, order: g.order, amount, ...what });
    } else if (g.net < -0.004) {
      addTo(debits, g.customerId, { date: g.date, order: g.order, amount: -g.net, refund: payment?.type === "customer_refund" });
    }
  }

  const byCustomer = new Map<string, SettledInvoice[]>();
  for (const r of all) {
    addTo(byCustomer, r.customerId, { id: r.id, number: r.number, date: r.date, total: Number(r.total), paid: Number(r.paid), ownAllocated: ownAllocated.get(r.id) ?? 0, own: own.get(r.id) ?? [] });
  }
  const parts = new Map<string, Part[]>();
  for (const [id, list] of byCustomer) for (const [invoiceId, p] of attributeCustomer(list, credits.get(id) ?? [], debits.get(id) ?? [])) parts.set(invoiceId, p);

  return { invoices: wanted.map((w) => ({ ...w, total: Number(w.total), parts: parts.get(w.id) ?? [] })), refunds };
}
