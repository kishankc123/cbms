"use server";

import { todayIso } from "@/lib/calendar";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { salesReturns, customers, type LineItem } from "@/db/schema";
import { salesReturnDetail, type DocumentDetailView } from "@/lib/ledger/document-detail";
import { requireTenantSession, can } from "@/lib/session";
import { postJournalEntry, reverseAllActiveEntriesForSource, type PostLineInput } from "@/lib/ledger/post";
import { findControlAccount } from "@/lib/ledger/control-accounts";
import { ensureSalesReturnsAccount } from "@/lib/ledger/return-accounts";
import { getOrCreateCustomerReceivableAccountId } from "@/lib/ledger/subledger-accounts";
import { assertPeriodOpen } from "@/lib/compliance/period-lock";
import { resettleParty } from "@/lib/ledger/party-settlement";
import { salesVatRate } from "@/lib/sales/vat";
import { assertInventoryDate, assertItemsUsable, assertStockTimeline, moveStock, unwindStock } from "@/lib/inventory/stock";
import { recalculateAfter } from "@/lib/inventory/recalc";
import { resolveProjectTag } from "@/lib/projects/tags";

const round2 = (n: number) => Math.round(n * 100) / 100;

export type SalesReturnLine = { itemId: string | null; description: string; rate: number; quantity: number; discount: number };
export type SalesReturnInput = {
  noteNumber: string;
  noteDate: string;
  customerId: string;
  lines: SalesReturnLine[];
  /** With Track COGS off: these goods were sold while it was on, so they go back into stock and their cost comes back. */
  oldStock?: boolean;
  /** The project the returned sale belonged to: the return takes its revenue off that project. */
  projectId?: string | null;
};

function computeLine(line: SalesReturnLine, vatRate: number) {
  const gross = round2(line.rate * line.quantity);
  const discount = round2(Math.min(Math.max(line.discount, 0), gross));
  const taxable = round2(gross - discount);
  const vat = round2(taxable * (vatRate / 100));
  return { gross, discount, taxable, vat };
}

function refresh() {
  for (const p of ["/return/sales", "/sales", "/chart-of-accounts", "/dashboard", "/journal", "/customers", "/inventory/items"]) revalidatePath(p);
}

/**
 * Records a sales return (debit note) for a customer. It undoes part of a sale:
 *   Dr Sales Returns (4050, contra-revenue; taxable) + Dr Tax Payable (VAT)  /  Cr the customer's receivable account
 * and, for stocked items, puts the goods back: Dr Inventory / Cr Cost of Goods Sold at cost.
 */
export async function createSalesReturn(input: SalesReturnInput) {
  const session = await requireTenantSession();
  if (!can(session, "sales", "create")) throw new Error("Not permitted");

  const noteNumber = input.noteNumber.trim();
  if (!noteNumber) throw new Error("Debit note number is required");
  if (!input.customerId) throw new Error("Select a customer");
  if (!input.noteDate) throw new Error("Date is required");

  const [customer] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.id, input.customerId), eq(customers.tenantId, session.tenantId)))
    .limit(1);
  if (!customer) throw new Error("Customer not found");

  const [dupe] = await db
    .select({ id: salesReturns.id })
    .from(salesReturns)
    .where(and(eq(salesReturns.tenantId, session.tenantId), eq(salesReturns.noteNumber, noteNumber)))
    .limit(1);
  if (dupe) throw new Error(`Debit note number ${noteNumber} is already used`);

  await assertPeriodOpen(session.tenantId, input.noteDate);

  // Taxed at the rate that applied on the return's OWN date, not today's.
  const vatRate = await salesVatRate(session.tenantId, input.noteDate);

  const validLines = input.lines.filter((l) => l.quantity > 0 && l.rate > 0);
  if (validLines.length === 0) throw new Error("Add at least one item line");
  await assertItemsUsable(session.tenantId, validLines);
  const keepStock = Boolean(input.oldStock);
  await assertInventoryDate(session.tenantId, input.noteDate, validLines, { keepStock });

  const computed = validLines.map((l) => computeLine(l, vatRate));
  const grossAmount = round2(computed.reduce((s, c) => s + c.gross, 0));
  const discountAmount = round2(computed.reduce((s, c) => s + c.discount, 0));
  const subtotal = round2(computed.reduce((s, c) => s + c.taxable, 0));
  const taxAmount = round2(computed.reduce((s, c) => s + c.vat, 0));
  const total = round2(subtotal + taxAmount);

  const projectId = await resolveProjectTag(session.tenantId, input.projectId);
  const arId = await getOrCreateCustomerReceivableAccountId(session.tenantId, input.customerId);
  const returnsAccount = await ensureSalesReturnsAccount(session.tenantId);
  let taxPayableId: string | null = null;
  if (taxAmount > 0) {
    const tax = await findControlAccount(session.tenantId, ["2100"], "Tax Payable");
    if (!tax) throw new Error("No Tax Payable account found — add one to the Chart of Accounts first");
    taxPayableId = tax.id;
  }
  let cogsId: string | null = null;
  let inventoryId: string | null = null;
  if (validLines.some((l) => l.itemId)) {
    const cogs = await findControlAccount(session.tenantId, ["5000"], "Cost of Goods Sold");
    const inventory = await findControlAccount(session.tenantId, ["1200"], "Inventory");
    if (!cogs || !inventory) throw new Error("Cost of Goods Sold and Inventory accounts are needed to return stocked items");
    cogsId = cogs.id;
    inventoryId = inventory.id;
  }

  const lineItems: LineItem[] = validLines.map((l) => ({
    itemId: l.itemId,
    description: l.description,
    quantity: l.quantity,
    unitPrice: l.rate,
    discount: l.discount,
    taxRate: vatRate,
  }));

  const [note] = await db
    .insert(salesReturns)
    .values({
      tenantId: session.tenantId,
      customerId: input.customerId,
      noteNumber,
      noteDate: input.noteDate,
      lineItems,
      grossAmount: grossAmount.toFixed(2),
      discountAmount: discountAmount.toFixed(2),
      subtotal: subtotal.toFixed(2),
      taxAmount: taxAmount.toFixed(2),
      total: total.toFixed(2),
    })
    .returning();

  let stockApplied = false;
  try {
    // The goods come back into stock at their current average cost; that is what is taken back out of cost of goods sold.
    const restocked = await moveStock(
      session.tenantId,
      { type: "sales_return", date: input.noteDate, sourceType: "sales_return", sourceId: note.id, userId: session.userId },
      validLines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })),
      { keepStock }
    );
    stockApplied = true;
    const cost = Math.abs(restocked.value);
    const lines: PostLineInput[] = [
      { accountId: returnsAccount.id, debitAmount: subtotal, description: `Sales return ${noteNumber}` },
      { accountId: arId, creditAmount: total, description: `Debit note ${noteNumber}` },
    ];
    if (taxAmount > 0 && taxPayableId) lines.splice(1, 0, { accountId: taxPayableId, debitAmount: taxAmount, description: `Tax on sales return ${noteNumber}` });
    await postJournalEntry({
      tenantId: session.tenantId,
      entryDate: input.noteDate,
      sourceType: "sales_return",
      sourceId: note.id,
      referenceNumber: noteNumber,
      memo: `Sales return ${noteNumber}`,
      createdBy: session.userId,
      lines,
      projectId,
    });

    if (cost > 0 && cogsId && inventoryId) {
      await postJournalEntry({
        tenantId: session.tenantId,
        entryDate: input.noteDate,
        sourceType: "sales_return",
        sourceId: note.id,
        referenceNumber: noteNumber,
        memo: `Stock returned on ${noteNumber}`,
        createdBy: session.userId,
        lines: [
          { accountId: inventoryId, debitAmount: cost, description: `Stock returned on ${noteNumber}` },
          { accountId: cogsId, creditAmount: cost, description: `Stock returned on ${noteNumber}` },
        ],
        projectId,
      });
    }
  } catch (e) {
    // Nothing was booked, so don't leave the document behind without its accounting.
    if (stockApplied) await unwindStock(session.tenantId, { date: input.noteDate, sourceType: "sales_return", sourceId: note.id, userId: session.userId }, { allowNegative: true }).catch(() => {});
    await reverseAllActiveEntriesForSource(session.tenantId, note.id, session.userId, `Rolled back ${noteNumber}`).catch(() => {});
    await db.delete(salesReturns).where(eq(salesReturns.id, note.id));
    throw e;
  }

  await resettleParty(session.tenantId, "customer", input.customerId);
  refresh();
  await recalculateAfter(session.tenantId, validLines.map((l) => l.itemId), session.userId, `Sales return ${noteNumber}`);
}

/** Voids a debit note: reverses what it posted and takes the returned stock back out. */
/** The details of one debit note for the pop-up on its row. */
export async function getSalesReturnDetail(noteId: string): Promise<DocumentDetailView> {
  const session = await requireTenantSession();
  if (!can(session, "sales", "view")) throw new Error("Not permitted");
  const detail = await salesReturnDetail(session.tenantId, noteId);
  if (!detail) throw new Error("Debit note not found");
  return { ...detail, canEdit: false, canVoid: can(session, "sales", "void"), canPay: false };
}

export async function voidSalesReturn(formData: FormData) {
  const session = await requireTenantSession();
  if (!can(session, "sales", "void")) throw new Error("Not permitted");

  const id = String(formData.get("noteId"));
  const [note] = await db
    .select()
    .from(salesReturns)
    .where(and(eq(salesReturns.id, id), eq(salesReturns.tenantId, session.tenantId)))
    .limit(1);
  if (!note) throw new Error("Debit note not found");
  if (note.status === "void") throw new Error("Debit note is already void");

  // The returned goods must still be there to take back out (checked before anything is reversed).
  await assertStockTimeline(session.tenantId, { excludeSource: { sourceType: "sales_return", sourceId: note.id }, keepStock: true });
  await unwindStock(session.tenantId, { date: todayIso(), sourceType: "sales_return", sourceId: note.id, userId: session.userId });
  await reverseAllActiveEntriesForSource(session.tenantId, note.id, session.userId, `Void of debit note ${note.noteNumber}`);
  await db.update(salesReturns).set({ status: "void" }).where(eq(salesReturns.id, id));
  await resettleParty(session.tenantId, "customer", note.customerId);
  refresh();
  await recalculateAfter(session.tenantId, ((note.lineItems ?? []) as { itemId?: string | null }[]).map((l) => l.itemId), session.userId, `Void of debit note ${note.noteNumber}`);
}
