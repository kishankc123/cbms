"use server";

import { revalidatePath } from "next/cache";
import { and, eq, isNull, or, desc, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  salesInvoices,
  journalEntries,
  journalLines,
  customers,
  type LineItem,
} from "@/db/schema";
import { salesInvoiceDetail, type DocumentDetailView } from "@/lib/ledger/document-detail";
import { requireTenantSession, can } from "@/lib/session";
import { postJournalEntry, reverseJournalEntry, type PostLineInput } from "@/lib/ledger/post";
import { resolveProjectTag } from "@/lib/projects/tags";
import { effectiveProjects, groupByProject, resolveLineProjects } from "@/lib/projects/line-projects";
import { revenueLinesByProject } from "@/lib/sales/revenue-by-project";
import { findControlAccount } from "@/lib/ledger/control-accounts";
import { getOrCreateCustomerReceivableAccountId } from "@/lib/ledger/subledger-accounts";
import { assertInventoryDate, assertItemsUsable, assertStockAvailable, hasStockHistory, hasTrackedItem, moveStock, unwindStock } from "@/lib/inventory/stock";
import { saleStockMethod } from "@/lib/inventory/record-method";
import { recalculateAfter } from "@/lib/inventory/recalc";
import { assertPeriodOpen } from "@/lib/compliance/period-lock";
import { resettleParty } from "@/lib/ledger/party-settlement";
import { salesVatRate } from "@/lib/sales/vat";
import { getSalesFormData } from "@/lib/sales/entry-data";
import { assertRevenueAccount, getRevenueAccounts, resolveRevenueLines } from "@/lib/sales/revenue-accounts";
import { assertSettlementAccounts, assertNoLaterPayments } from "@/lib/ledger/account-guards";
import { todayIso } from "@/lib/calendar";
import { isCashSaleCustomer } from "@/lib/sales/cash-sale";
import { changeReconciledSalesInvoice, type ReconciledInvoiceEdit } from "@/lib/sales/reconciled-invoice";
import { isSourceReconciled, reverseReclassForSource } from "@/lib/ledger/reclass";
import {
  PartialBatchError,
  deleteEmbeddedPaymentsForInvoice,
  discardInvoice,
  ensureBankAccount,
  ensureCashCustomer,
  insertEmbeddedCustomerPayment,
  postSalesBatch,
  takenInvoiceNumbers,
  type BatchInvoiceRow,
  type BatchPaymentLine,
  type SalesBillType,
} from "@/lib/sales/invoice-records";

const round2 = (n: number) => Math.round(n * 100) / 100;

async function assertInvoiceNumberFree(tenantId: string, invoiceNumber: string, excludeInvoiceId?: string) {
  if ((await takenInvoiceNumbers(tenantId, excludeInvoiceId)).has(invoiceNumber)) throw new Error(`Invoice number ${invoiceNumber} is already used`);
}

// A reversal entry is itself never marked isReversed, so at any time there
// can be more than one isReversed=false row sharing a sourceId (the latest
// correct repost, plus older reversal entries sitting inert). Reversing all
// of them would reverse-a-reversal and resurrect stale amounts — only the
// single most recent one is ever the "currently in force" entry.
async function reverseLatestActiveEntry(tenantId: string, where: SQL | undefined, userId: string, memo: string) {
  const [entry] = await db
    .select()
    .from(journalEntries)
    .where(and(where, isNull(journalEntries.reversalOfId))) // a reversal is never itself reversed
    .orderBy(desc(journalEntries.createdAt))
    .limit(1);

  if (entry) {
    await reverseJournalEntry(tenantId, entry.id, userId, memo);
  }
}

// Reverses an invoice's active "sale" entry (AR/Revenue) and, if any, its
// active "receipt" entry (payment) — so editing or voiding an invoice fully
// undoes what it posted. Receipt entries posted before sourceId was tracked
// on them have no sourceId to match, so they're also matched by their old
// fixed memo text as a fallback.
async function reverseActiveEntriesForInvoice(
  tenantId: string,
  invoiceId: string,
  invoiceNumber: string,
  userId: string,
  memo: string
) {
  await reverseLatestActiveEntry(
    tenantId,
    and(
      eq(journalEntries.tenantId, tenantId),
      eq(journalEntries.sourceType, "sale"),
      eq(journalEntries.sourceId, invoiceId),
      eq(journalEntries.isReversed, false)
    ),
    userId,
    memo
  );

  await reverseLatestActiveEntry(
    tenantId,
    and(
      eq(journalEntries.tenantId, tenantId),
      eq(journalEntries.sourceType, "receipt"),
      eq(journalEntries.isReversed, false),
      or(eq(journalEntries.sourceId, invoiceId), eq(journalEntries.memo, `Payment received for ${invoiceNumber}`))
    ),
    userId,
    memo
  );

  // Cost-of-goods-sold for stockable items posts as its own "expense"-sourced
  // entry against the same invoice — reversed alongside the sale/receipt
  // entries on edit or void.
  await reverseLatestActiveEntry(
    tenantId,
    and(
      eq(journalEntries.tenantId, tenantId),
      eq(journalEntries.sourceType, "expense"),
      eq(journalEntries.sourceId, invoiceId),
      eq(journalEntries.isReversed, false)
    ),
    userId,
    memo
  );

  // Vouchers posted by changes made after the invoice was reconciled (a change of customer or revenue account) go back with it.
  await reverseReclassForSource(tenantId, invoiceId, userId, memo);
}

// Books the cost side of a sale for stockable items — Dr Cost of Goods Sold,
// Cr Inventory — as its own "expense"-sourced entry tied to the invoice.
// Skipped entirely (no entry posted) when nothing sold has a cost basis.
async function postCogsEntry(
  tenantId: string,
  entryDate: string,
  invoiceId: string,
  invoiceNumber: string,
  userId: string,
  /** What the goods cost, for each Cost of Goods Sold account (the item's group). */
  costs: Map<string, number>,
  /** The invoice's project: the cost of what was sold is a cost of the project too. */
  projectId: string | null = null
) {
  const groups = [...costs].filter(([, amount]) => amount > 0);
  if (groups.length === 0) return;
  const cost = round2(groups.reduce((s, [, amount]) => s + amount, 0));

  const inventory = await findControlAccount(tenantId, ["1200"], "Inventory");
  if (!inventory) throw new Error("No Inventory account found — add one to the Chart of Accounts first");

  await postJournalEntry({
    tenantId,
    entryDate,
    sourceType: "expense",
    sourceId: invoiceId,
    referenceNumber: invoiceNumber,
    memo: `COGS for invoice ${invoiceNumber}`,
    createdBy: userId,
    lines: [
      ...groups.map(([accountId, amount]) => ({ accountId, debitAmount: amount, description: `COGS for invoice ${invoiceNumber}` })),
      { accountId: inventory.id, creditAmount: cost, description: `COGS for invoice ${invoiceNumber}` },
    ],
    projectId,
  });
}

export type { BatchPaymentLine, BatchInvoiceRow, SalesBillType } from "@/lib/sales/invoice-records";

// This is the only place the Multi-Invoice grid writes — the grid's RECORD PAY button only captures payment intent
// locally; nothing is persisted until this runs (triggered solely by the page's Save button). The writing itself is
// shared with Import Sales (lib/sales/invoice-records.ts).
export async function recordSalesBatch(input: { rows: BatchInvoiceRow[] }) {
  const session = await requireTenantSession();
  if (!can(session, "sales", "create")) throw new Error("Not permitted");
  try {
    await postSalesBatch({ tenantId: session.tenantId, userId: session.userId }, input.rows);
  } catch (e) {
    // The form reports a plain message, whether or not some earlier rows were already saved.
    if (e instanceof PartialBatchError) throw new Error(e.message);
    throw e;
  }

  revalidatePath("/sales");
  revalidatePath("/sales/invoices");
  revalidatePath("/dashboard");
  revalidatePath("/journal");
  revalidatePath("/customers");
}

/** The details of one invoice for the pop-up on its row, with what this person may do with it. */
export async function getInvoiceDetail(invoiceId: string): Promise<DocumentDetailView> {
  const session = await requireTenantSession();
  if (!can(session, "sales", "view")) throw new Error("Not permitted");
  const detail = await salesInvoiceDetail(session.tenantId, invoiceId);
  if (!detail) throw new Error("Invoice not found");
  return { ...detail, canEdit: can(session, "sales", "edit"), canVoid: can(session, "sales", "void"), canPay: can(session, "payments", "create") };
}

export async function voidInvoice(formData: FormData) {
  const session = await requireTenantSession();
  if (!can(session, "sales", "void")) throw new Error("Not permitted");

  const invoiceId = String(formData.get("invoiceId"));

  const [invoice] = await db
    .select()
    .from(salesInvoices)
    .where(and(eq(salesInvoices.id, invoiceId), eq(salesInvoices.tenantId, session.tenantId)))
    .limit(1);
  if (!invoice) throw new Error("Invoice not found");
  if (invoice.status === "void") throw new Error("Invoice is already void");
  await assertNoLaterPayments(session.tenantId, "sales_invoice", invoiceId, "invoice");

  await reverseActiveEntriesForInvoice(
    session.tenantId,
    invoiceId,
    invoice.invoiceNumber,
    session.userId,
    `Void of invoice ${invoice.invoiceNumber}`
  );
  await deleteEmbeddedPaymentsForInvoice(session.tenantId, invoiceId);
  await unwindStock(session.tenantId, { date: todayIso(), sourceType: "sale", sourceId: invoiceId, userId: session.userId });

  await db.update(salesInvoices).set({ status: "void" }).where(eq(salesInvoices.id, invoiceId));
  await resettleParty(session.tenantId, "customer", invoice.customerId);

  revalidatePath("/sales");
  revalidatePath("/sales/invoices");
  revalidatePath("/dashboard");
  revalidatePath("/journal");
  revalidatePath("/customers");
  revalidatePath("/inventory/items");
  // Later sales were costed with these goods in the average — replay the history so they are costed right.
  await recalculateAfter(session.tenantId, ((invoice.lineItems ?? []) as LineItem[]).map((l) => l.itemId), session.userId, `Void of invoice ${invoice.invoiceNumber}`);
}

export type SingleInvoiceEditLine = {
  itemId: string | null;
  description: string;
  rate: number;
  quantity: number;
  discount: number;
  /** A project of this line's own; blank, it follows the invoice's. */
  projectId?: string | null;
};

/** The invoice, and the customers, items and accounts its form offers, read side by side in one request when it is opened for editing. */
export async function openSalesInvoiceForEdit(invoiceId: string) {
  const session = await requireTenantSession();
  if (!can(session, "sales", "edit")) throw new Error("Not permitted");
  const [invoice, options] = await Promise.all([getSalesInvoiceForEdit(invoiceId), getSalesFormData(session.tenantId)]);
  return { invoice, options };
}

/** The revenue accounts an invoice can be booked to (lowest level only), for the pickers on the invoice forms. */
export async function getRevenueAccountOptions() {
  const session = await requireTenantSession();
  if (!can(session, "sales", "create") && !can(session, "sales", "edit")) throw new Error("Not permitted");
  return getRevenueAccounts(session.tenantId);
}

// The "Cash Sale" stand-in customer is not shown as a chosen customer: such an invoice opens with the customer left blank.
async function isCashSale(tenantId: string, customerId: string) {
  const [c] = await db.select({ name: customers.name }).from(customers).where(and(eq(customers.id, customerId), eq(customers.tenantId, tenantId))).limit(1);
  return isCashSaleCustomer(c?.name);
}

// With no customer, the sale must be paid in full on the spot: it goes to the "Cash Sale" customer. A shortfall needs a real customer to owe it.
async function customerForSale(tenantId: string, customerId: string, total: number, paid: number) {
  if (customerId) return customerId;
  if (!(total > 0 && paid >= total - 0.004)) throw new Error("Choose a customer, or record the full payment to save it as a cash sale.");
  return ensureCashCustomer(tenantId);
}

export type SingleInvoiceEditData = {
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string | null;
  customerId: string;
  billType: SalesBillType;
  revenueAccountId: string | null;
  /** The project the sale belongs to. */
  projectId: string | null;
  lines: SingleInvoiceEditLine[];
  payments: BatchPaymentLine[];
  /** A line of it was matched to a bank statement or ticked in a cash reconciliation: its date, items and payments are locked, and the customer, revenue account and details can change. */
  reconciled: boolean;
};

// Payments aren't stored on the invoice row itself, so the split is
// reconstructed from the invoice's active "receipt" journal entry. An
// invoice created via Multi-invoice has no line items (it only ever stored
// gross/discount totals) — that's synthesized here as a single "Custom" line
// so editing always lands in the Single invoice format, letting the user add
// real item detail to it from that point on.
export async function getSalesInvoiceForEdit(invoiceId: string): Promise<SingleInvoiceEditData> {
  const session = await requireTenantSession();
  if (!can(session, "sales", "edit")) throw new Error("Not permitted");

  const [invoice] = await db
    .select()
    .from(salesInvoices)
    .where(and(eq(salesInvoices.id, invoiceId), eq(salesInvoices.tenantId, session.tenantId)))
    .limit(1);
  if (!invoice) throw new Error("Invoice not found");

  const [receiptEntry] = await db
    .select()
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.tenantId, session.tenantId),
        eq(journalEntries.sourceType, "receipt"),
        eq(journalEntries.sourceId, invoiceId),
        eq(journalEntries.isReversed, false)
      )
    )
    .orderBy(desc(journalEntries.createdAt))
    .limit(1);

  let payments: BatchPaymentLine[] = [];
  if (receiptEntry) {
    const lines = await db.select().from(journalLines).where(eq(journalLines.journalEntryId, receiptEntry.id));
    payments = lines
      .filter((l) => Number(l.debitAmount) > 0)
      .map((l) => ({ accountId: l.accountId, amount: Number(l.debitAmount), modeId: l.paymentModeId }));
  }

  const storedLines = (invoice.lineItems ?? []) as LineItem[];
  const lines: SingleInvoiceEditLine[] =
    storedLines.length > 0
      ? storedLines.map((l) => ({
          itemId: l.itemId ?? null,
          description: l.description,
          rate: l.unitPrice,
          quantity: l.quantity,
          discount: l.discount ?? 0,
          ...(l.projectId ? { projectId: l.projectId } : {}),
        }))
      : [
          {
            itemId: null,
            description: "",
            rate: Number(invoice.grossAmount),
            quantity: 1,
            discount: Number(invoice.discountAmount),
          },
        ];

  return {
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    invoiceDate: invoice.invoiceDate,
    dueDate: invoice.dueDate,
    customerId: (await isCashSale(session.tenantId, invoice.customerId)) ? "" : invoice.customerId,
    billType: invoice.taxTreatment,
    revenueAccountId: invoice.revenueAccountId,
    projectId: invoice.projectId,
    lines,
    payments,
    reconciled: await isSourceReconciled(session.tenantId, invoiceId),
  };
}

/**
 * Editing a sales invoice that has been reconciled: the date, items, totals and payments stay as they were; the customer, revenue account, invoice number
 * and due date can change. Moving the customer or revenue account is recorded as a small voucher, with the reason.
 */
export async function updateReconciledSalesInvoice(input: ReconciledInvoiceEdit) {
  const session = await requireTenantSession();
  if (!can(session, "sales", "edit")) throw new Error("Not permitted");
  const result = await changeReconciledSalesInvoice(session.tenantId, session.userId, input);
  revalidatePath("/sales");
  revalidatePath("/sales/invoices");
  revalidatePath("/dashboard");
  revalidatePath("/journal");
  revalidatePath("/customers");
  return result;
}

export type UpdateSingleInvoiceInput = SingleInvoiceInput & { invoiceId: string };

// Editing reverses the invoice's old entries (sale + receipt) and posts
// fresh ones from the updated fields, same correction pattern used
// everywhere else in the ledger.
export async function updateSingleInvoice(input: UpdateSingleInvoiceInput) {
  const session = await requireTenantSession();
  if (!can(session, "sales", "edit")) throw new Error("Not permitted");

  const [existing] = await db
    .select()
    .from(salesInvoices)
    .where(and(eq(salesInvoices.id, input.invoiceId), eq(salesInvoices.tenantId, session.tenantId)))
    .limit(1);
  if (!existing) throw new Error("Invoice not found");
  if (existing.status === "void") throw new Error("Cannot edit a void invoice");

  const invoiceNumber = input.invoiceNumber.trim();
  if (!invoiceNumber) throw new Error("Invoice number is required");
  if (!input.invoiceDate) throw new Error("Invoice date is required");
  await assertInvoiceNumberFree(session.tenantId, invoiceNumber, input.invoiceId);
  // Editing reverses the old entries (dated today) and re-posts on the invoice date — both periods must be open,
  // checked before anything is reversed so a locked period cannot leave the invoice half-edited.
  await assertPeriodOpen(session.tenantId, input.invoiceDate);
  await assertPeriodOpen(session.tenantId, todayIso());
  await assertNoLaterPayments(session.tenantId, "sales_invoice", input.invoiceId, "invoice");
  await assertSettlementAccounts(session.tenantId, input.payments.filter((p) => p.amount > 0).map((p) => p.accountId));

  const billType: SalesBillType = input.billType ?? "taxable";
  // The rate that applied on the invoice's OWN date, not today's — zero for a Zero-rated bill regardless.
  const vatRate = billType === "taxable" ? await salesVatRate(session.tenantId, input.invoiceDate) : 0;

  const validLines = input.lines.filter((l) => l.quantity > 0 && l.rate > 0);
  if (validLines.length === 0) throw new Error("Add at least one item line");

  const computed = validLines.map((l) => computeSingleLine(l, vatRate));
  const grossAmount = round2(computed.reduce((s, c) => s + c.gross, 0));
  const discountAmount = round2(computed.reduce((s, c) => s + c.discount, 0));
  const subtotal = round2(computed.reduce((s, c) => s + c.taxable, 0));
  const taxAmount = round2(computed.reduce((s, c) => s + c.vat, 0));
  const total = round2(subtotal + taxAmount);
  // What is taken out of stock must be there (counting what this invoice already holds), unless negative stock is allowed.
  await assertItemsUsable(session.tenantId, validLines, { stillAllowed: ((existing.lineItems ?? []) as LineItem[]).map((l) => l.itemId) });
  // The invoice keeps the method it was saved with: one that moved stock still does (and still costs the goods) with Track COGS off.
  const stockMethod = saleStockMethod({
    movedStock: await hasStockHistory(session.tenantId, "sale", input.invoiceId),
    namesStockItem: await hasTrackedItem(session.tenantId, ((existing.lineItems ?? []) as LineItem[]).map((l) => l.itemId)),
  });
  const keepStock = stockMethod === "keep";
  if (stockMethod !== "none") {
    await assertInventoryDate(session.tenantId, input.invoiceDate, validLines, { keepStock });
    await assertStockAvailable(session.tenantId, validLines, { date: input.invoiceDate, excludeSource: { sourceType: "sale", sourceId: input.invoiceId }, keepStock });
  }

  const paid = round2(input.payments.filter((p) => p.accountId && p.amount > 0).reduce((s, p) => s + p.amount, 0));
  if (paid > total + 0.004) throw new Error("Recorded payment exceeds the invoice total");
  const status = total > 0 && paid >= total ? "paid" : paid > 0 ? "partially_paid" : "sent";

  const customerId = await customerForSale(session.tenantId, input.customerId, total, paid);
  const arId = await getOrCreateCustomerReceivableAccountId(session.tenantId, customerId);
  // Each line posts to ITS OWN revenue account if it has one, else the shared default — never one aggregate
  // line, so a Product and a Service with different accounts both land correctly in the same entry.
  // A revenue account chosen for the invoice takes every line to it.
  const revenueAccountId = input.revenueAccountId ? await assertRevenueAccount(session.tenantId, input.revenueAccountId) : null;
  // Checked before anything is reversed, like the rest.
  const projectId = await resolveProjectTag(session.tenantId, input.projectId, existing.projectId);
  await resolveLineProjects(session.tenantId, validLines, (existing.lineItems ?? []) as LineItem[]);
  const lineProjects = effectiveProjects(validLines, projectId);
  const revenueLines = await revenueLinesByProject(session.tenantId, revenueAccountId, validLines, computed.map((c) => c.taxable), lineProjects);

  let taxPayableId: string | null = null;
  if (taxAmount > 0) {
    const taxPayable = await findControlAccount(session.tenantId, ["2100"], "Tax Payable");
    if (!taxPayable) throw new Error("No Tax Payable account found — add one to the Chart of Accounts first");
    taxPayableId = taxPayable.id;
  }

  await reverseActiveEntriesForInvoice(
    session.tenantId,
    input.invoiceId,
    existing.invoiceNumber,
    session.userId,
    `Edit of invoice ${existing.invoiceNumber}`
  );
  await deleteEmbeddedPaymentsForInvoice(session.tenantId, input.invoiceId);
  await unwindStock(session.tenantId, { date: existing.invoiceDate, sourceType: "sale", sourceId: input.invoiceId, userId: session.userId });
  // The goods of each project's lines are taken out on their own, so each project gets its own cost of goods sold.
  const costs = new Map<string | null, Map<string, number>>();
  if (stockMethod !== "none") {
    for (const [project, at] of groupByProject(lineProjects)) {
      const moved = await moveStock(
        session.tenantId,
        { type: "sale", date: input.invoiceDate, sourceType: "sale", sourceId: input.invoiceId, userId: session.userId, costProjectId: project ?? projectId },
        at.map((i) => ({ itemId: validLines[i].itemId, quantity: -validLines[i].quantity })),
        { keepStock }
      );
      costs.set(project, moved.costs);
    }
  }

  await db
    .update(salesInvoices)
    .set({
      customerId: customerId,
      invoiceNumber,
      invoiceDate: input.invoiceDate,
      dueDate: input.dueDate || null,
      lineItems: validLines.map((l) => ({
        itemId: l.itemId,
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.rate,
        discount: l.discount,
        taxRate: vatRate,
        ...(l.projectId ? { projectId: l.projectId } : {}),
      })),
      grossAmount: grossAmount.toFixed(2),
      discountAmount: discountAmount.toFixed(2),
      subtotal: subtotal.toFixed(2),
      taxTreatment: billType,
      taxAmount: taxAmount.toFixed(2),
      total: total.toFixed(2),
      amountPaid: paid.toFixed(2),
      status,
      revenueAccountId,
      projectId,
    })
    .where(eq(salesInvoices.id, input.invoiceId));

  const lines: PostLineInput[] = [
    { accountId: arId, debitAmount: total, description: `Invoice ${invoiceNumber}` },
    ...revenueLines.map((r) => ({ accountId: r.accountId, creditAmount: r.amount, description: `Invoice ${invoiceNumber}`, projectId: r.projectId })),
  ];
  if (taxAmount > 0 && taxPayableId) {
    lines.push({ accountId: taxPayableId, creditAmount: taxAmount, description: `Tax on invoice ${invoiceNumber}` });
  }

  await postJournalEntry({
    tenantId: session.tenantId,
    entryDate: input.invoiceDate,
    sourceType: "sale",
    sourceId: input.invoiceId,
    referenceNumber: invoiceNumber,
    memo: `Sales invoice ${invoiceNumber} (edited)`,
    createdBy: session.userId,
    lines,
    projectId,
  });

  for (const [project, cost] of costs) await postCogsEntry(session.tenantId, input.invoiceDate, input.invoiceId, invoiceNumber, session.userId, cost, project);

  if (paid > 0) {
    const paymentLines = input.payments.filter((p) => p.accountId && p.amount > 0);
    const receiptLines: PostLineInput[] = paymentLines.map((p) => ({
      accountId: p.accountId,
      paymentModeId: p.modeId,
      debitAmount: p.amount,
      description: `Payment received for ${invoiceNumber}`,
    }));
    receiptLines.push({ accountId: arId, creditAmount: paid, description: `Payment received for ${invoiceNumber}` });

    const receiptEntry = await postJournalEntry({
      tenantId: session.tenantId,
      entryDate: input.invoiceDate,
      sourceType: "receipt",
      sourceId: input.invoiceId,
      referenceNumber: invoiceNumber,
      memo: `Payment received for ${invoiceNumber} (edited)`,
      createdBy: session.userId,
      lines: receiptLines,
    });

    await ensureBankAccount(session.tenantId, paymentLines[0].accountId);
    await insertEmbeddedCustomerPayment(
      session.tenantId,
      session.userId,
      customerId,
      input.invoiceId,
      input.invoiceDate,
      paid,
      paymentLines[0].accountId,
      receiptEntry.id,
      invoiceNumber,
      paymentLines[0].modeId
    );
  }

  revalidatePath("/sales");
  revalidatePath("/sales/invoices");
  revalidatePath("/dashboard");
  revalidatePath("/journal");
  revalidatePath("/customers");
  await resettleParty(session.tenantId, "customer", existing.customerId);
  await resettleParty(session.tenantId, "customer", customerId);
  revalidatePath("/inventory/items");
  await recalculateAfter(session.tenantId, [...validLines, ...((existing.lineItems ?? []) as LineItem[])].map((l) => l.itemId), session.userId, `Edit of invoice ${invoiceNumber}`);
}

export type SingleInvoiceLine = {
  itemId: string | null;
  description: string;
  rate: number;
  quantity: number;
  discount: number;
  /** A project of this line's own; blank, the line follows the invoice's project. */
  projectId?: string | null;
};

export type SingleInvoicePayment = { accountId: string; amount: number; modeId?: string | null };

export type SingleInvoiceInput = {
  invoiceNumber: string;
  invoiceDate: string;
  dueDate?: string | null;
  /** Blank only for a sale paid in full (a cash sale). */
  customerId: string;
  billType?: SalesBillType;
  /** Book the whole invoice to this revenue account; blank: each item's own account, else Sales Revenue. */
  revenueAccountId?: string | null;
  /** The project the sale belongs to. Left out, an invoice keeps the project it has; null means none. */
  projectId?: string | null;
  lines: SingleInvoiceLine[];
  payments: SingleInvoicePayment[];
};

function computeSingleLine(line: SingleInvoiceLine, vatRate: number) {
  const gross = round2(line.rate * line.quantity);
  const discount = round2(Math.min(Math.max(line.discount, 0), gross));
  const taxable = round2(gross - discount);
  const vat = round2(taxable * (vatRate / 100));
  const total = round2(taxable + vat);
  return { gross, discount, taxable, vat, total };
}

// A Single invoice is one customer bill with multiple item lines — the same
// shape as a Stockable purchase invoice, just on the sales side. Unlike
// Multi-invoice's batch grid, this creates exactly one invoice per Save. The customer may be left blank only when the sale is paid in full: it is then a cash sale.
export async function createSingleInvoice(input: SingleInvoiceInput) {
  const session = await requireTenantSession();
  if (!can(session, "sales", "create")) throw new Error("Not permitted");

  const invoiceNumber = input.invoiceNumber.trim();
  if (!invoiceNumber) throw new Error("Invoice number is required");
  if (!input.invoiceDate) throw new Error("Invoice date is required");
  await assertInvoiceNumberFree(session.tenantId, invoiceNumber);
  await assertPeriodOpen(session.tenantId, input.invoiceDate);
  await assertSettlementAccounts(session.tenantId, input.payments.filter((p) => p.amount > 0).map((p) => p.accountId));

  const billType: SalesBillType = input.billType ?? "taxable";
  // The rate that applied on the invoice's OWN date, not today's — zero for a Zero-rated bill regardless.
  const vatRate = billType === "taxable" ? await salesVatRate(session.tenantId, input.invoiceDate) : 0;

  const validLines = input.lines.filter((l) => l.quantity > 0 && l.rate > 0);
  if (validLines.length === 0) throw new Error("Add at least one item line");

  const computed = validLines.map((l) => computeSingleLine(l, vatRate));
  const grossAmount = round2(computed.reduce((s, c) => s + c.gross, 0));
  const discountAmount = round2(computed.reduce((s, c) => s + c.discount, 0));
  const subtotal = round2(computed.reduce((s, c) => s + c.taxable, 0));
  const taxAmount = round2(computed.reduce((s, c) => s + c.vat, 0));
  const total = round2(subtotal + taxAmount);

  const paid = round2(input.payments.filter((p) => p.accountId && p.amount > 0).reduce((s, p) => s + p.amount, 0));
  if (paid > total + 0.004) throw new Error("Recorded payment exceeds the invoice total");
  const status = total > 0 && paid >= total ? "paid" : paid > 0 ? "partially_paid" : "sent";
  // What is sold must be in stock, unless the organization allows negative stock.
  await assertItemsUsable(session.tenantId, validLines);
  await assertInventoryDate(session.tenantId, input.invoiceDate, validLines);
  await assertStockAvailable(session.tenantId, validLines, { date: input.invoiceDate });

  const customerId = await customerForSale(session.tenantId, input.customerId, total, paid);
  const arId = await getOrCreateCustomerReceivableAccountId(session.tenantId, customerId);
  // Each line posts to ITS OWN revenue account if it has one, else the shared default — never one aggregate
  // line, so a Product and a Service with different accounts both land correctly in the same entry.
  // A revenue account chosen for the invoice takes every line to it.
  const revenueAccountId = input.revenueAccountId ? await assertRevenueAccount(session.tenantId, input.revenueAccountId) : null;
  const projectId = await resolveProjectTag(session.tenantId, input.projectId);
  await resolveLineProjects(session.tenantId, validLines);
  const lineProjects = effectiveProjects(validLines, projectId);
  const revenueLines = await revenueLinesByProject(session.tenantId, revenueAccountId, validLines, computed.map((c) => c.taxable), lineProjects);

  let taxPayableId: string | null = null;
  if (taxAmount > 0) {
    const taxPayable = await findControlAccount(session.tenantId, ["2100"], "Tax Payable");
    if (!taxPayable) throw new Error("No Tax Payable account found — add one to the Chart of Accounts first");
    taxPayableId = taxPayable.id;
  }

  const [invoice] = await db
    .insert(salesInvoices)
    .values({
      tenantId: session.tenantId,
      customerId: customerId,
      invoiceNumber,
      invoiceDate: input.invoiceDate,
      dueDate: input.dueDate || null,
      lineItems: validLines.map((l) => ({
        itemId: l.itemId,
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.rate,
        discount: l.discount,
        taxRate: vatRate,
        ...(l.projectId ? { projectId: l.projectId } : {}),
      })),
      grossAmount: grossAmount.toFixed(2),
      discountAmount: discountAmount.toFixed(2),
      subtotal: subtotal.toFixed(2),
      taxTreatment: billType,
      taxAmount: taxAmount.toFixed(2),
      total: total.toFixed(2),
      amountPaid: paid.toFixed(2),
      status,
      revenueAccountId,
      projectId,
    })
    .returning();

  let stockApplied = false;
  try {
    const lines: PostLineInput[] = [
      { accountId: arId, debitAmount: total, description: `Invoice ${invoiceNumber}` },
      ...revenueLines.map((r) => ({ accountId: r.accountId, creditAmount: r.amount, description: `Invoice ${invoiceNumber}`, projectId: r.projectId })),
    ];
    if (taxAmount > 0 && taxPayableId) {
      lines.push({ accountId: taxPayableId, creditAmount: taxAmount, description: `Tax on invoice ${invoiceNumber}` });
    }

    await postJournalEntry({
      tenantId: session.tenantId,
      entryDate: input.invoiceDate,
      sourceType: "sale",
      sourceId: invoice.id,
      referenceNumber: invoiceNumber,
      memo: `Sales invoice ${invoiceNumber}`,
      createdBy: session.userId,
      lines,
      projectId,
    });

    // The goods leave stock at their average cost; that cost is the cost of goods sold. The lines of each project are taken out on their own, so each project gets its own cost.
    for (const [project, at] of groupByProject(lineProjects)) {
      const issued = await moveStock(
        session.tenantId,
        { type: "sale", date: input.invoiceDate, sourceType: "sale", sourceId: invoice.id, userId: session.userId, costProjectId: project ?? projectId },
        at.map((i) => ({ itemId: validLines[i].itemId, quantity: -validLines[i].quantity }))
      );
      stockApplied = true;
      await postCogsEntry(session.tenantId, input.invoiceDate, invoice.id, invoiceNumber, session.userId, issued.costs, project);
    }

    if (paid > 0) {
      const paymentLines = input.payments.filter((p) => p.accountId && p.amount > 0);
      const receiptLines: PostLineInput[] = paymentLines.map((p) => ({
        accountId: p.accountId,
        paymentModeId: p.modeId,
        debitAmount: p.amount,
        description: `Payment received for ${invoiceNumber}`,
      }));
      receiptLines.push({ accountId: arId, creditAmount: paid, description: `Payment received for ${invoiceNumber}` });

      const receiptEntry = await postJournalEntry({
        tenantId: session.tenantId,
        entryDate: input.invoiceDate,
        sourceType: "receipt",
        sourceId: invoice.id,
        referenceNumber: invoiceNumber,
        memo: `Payment received for ${invoiceNumber}`,
        createdBy: session.userId,
        lines: receiptLines,
      });

      await ensureBankAccount(session.tenantId, paymentLines[0].accountId);
      await insertEmbeddedCustomerPayment(
        session.tenantId,
        session.userId,
        customerId,
        invoice.id,
        input.invoiceDate,
        paid,
        paymentLines[0].accountId,
        receiptEntry.id,
        invoiceNumber,
        paymentLines[0].modeId
      );
    }
  } catch (e) {
    if (stockApplied) await unwindStock(session.tenantId, { date: input.invoiceDate, sourceType: "sale", sourceId: invoice.id, userId: session.userId }).catch(() => {});
    await discardInvoice(session.tenantId, invoice.id, session.userId);
    throw e;
  }

  // Money the customer paid ahead settles their oldest invoices first (it is on their ledger).
  await resettleParty(session.tenantId, "customer", customerId);

  revalidatePath("/sales");
  revalidatePath("/sales/invoices");
  revalidatePath("/dashboard");
  revalidatePath("/journal");
  revalidatePath("/customers");
  revalidatePath("/inventory/items");
  await recalculateAfter(session.tenantId, validLines.map((l) => l.itemId), session.userId, `Invoice ${invoiceNumber}`);
}
