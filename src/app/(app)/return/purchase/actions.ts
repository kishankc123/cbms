"use server";

import { todayIso } from "@/lib/calendar";
import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { purchaseReturns, tenants, vendors, items, type PurchaseLineItem } from "@/db/schema";
import { purchaseReturnDetail, type DocumentDetailView } from "@/lib/ledger/document-detail";
import { requireTenantSession, can } from "@/lib/session";
import { postJournalEntry, reverseAllActiveEntriesForSource, type PostLineInput } from "@/lib/ledger/post";
import { findControlAccount } from "@/lib/ledger/control-accounts";
import { getOrCreateSupplierPayableAccountId } from "@/lib/ledger/subledger-accounts";
import { assertPeriodOpen } from "@/lib/compliance/period-lock";
import { resettleParty } from "@/lib/ledger/party-settlement";
import { allocateProportional, assertInventoryDate, assertItemsUsable, assertStockTimeline, getTrackInventory, moveStock, unwindStock } from "@/lib/inventory/stock";
import { withPurchaseGroup } from "@/lib/ledger/cost-groups";
import { recalculateAfter } from "@/lib/inventory/recalc";
import { inputVatClaimable } from "@/lib/purchases/vat";
import { getTaxRate } from "@/lib/compliance/tax-rates";
import { lineVatRate } from "@/lib/purchases/vat-lines";
import { resolveLineProjects } from "@/lib/projects/line-projects";

const round2 = (n: number) => Math.round(n * 100) / 100;

export type PurchaseReturnInput = {
  noteNumber: string;
  noteDate: string;
  vendorId: string;
  /** True when the goods came on a VAT bill, so the input VAT is claimed back too — on the lines that carried it: each line says whether it is taxable. */
  withVat: boolean;
  lines: PurchaseLineItem[];
  /** With Track COGS off: these goods are held in stock (bought while it was on), so they leave stock and come off Inventory. */
  oldStock?: boolean;
};

function computeLine(line: PurchaseLineItem, vatRate: number) {
  const gross = round2(line.rate * line.quantity);
  const discount = round2(Math.min(Math.max(line.discount, 0), gross));
  const taxable = round2(gross - discount);
  const vat = round2(taxable * (vatRate / 100));
  return { gross, discount, taxable, vat };
}

function refresh() {
  for (const p of ["/return/purchase", "/purchases", "/purchases/stockable", "/dashboard", "/journal", "/suppliers", "/inventory/items", "/chart-of-accounts"]) revalidatePath(p);
}

/**
 * Records a purchase return (credit note to the supplier): goods sent back. It undoes part of a purchase:
 *   Dr the supplier's payable account (total)  /  Cr Inventory (taxable) + Cr Tax Receivable (input VAT)
 * and takes the quantity out of stock. With Track COGS off the lines are typed text: the purchase group of each is credited instead of Inventory and no stock moves,
 * unless the goods are ones still held in stock (`oldStock`).
 */
export async function createPurchaseReturn(input: PurchaseReturnInput) {
  const session = await requireTenantSession();
  if (!can(session, "purchases", "create")) throw new Error("Not permitted");
  const tracking = await getTrackInventory(session.tenantId);
  const keepStock = Boolean(input.oldStock);
  const typed = !tracking && !keepStock;

  const noteNumber = input.noteNumber.trim();
  if (!noteNumber) throw new Error("Credit note number is required");
  if (!input.vendorId) throw new Error("Select a supplier");
  if (!input.noteDate) throw new Error("Date is required");

  const [vendor] = await db
    .select({ id: vendors.id })
    .from(vendors)
    .where(and(eq(vendors.id, input.vendorId), eq(vendors.tenantId, session.tenantId)))
    .limit(1);
  if (!vendor) throw new Error("Supplier not found");

  const [dupe] = await db
    .select({ id: purchaseReturns.id })
    .from(purchaseReturns)
    .where(and(eq(purchaseReturns.tenantId, session.tenantId), eq(purchaseReturns.noteNumber, noteNumber)))
    .limit(1);
  if (dupe) throw new Error(`Credit note number ${noteNumber} is already used`);

  await assertPeriodOpen(session.tenantId, input.noteDate);

  // Taxed at the rate that applied on the return's OWN date, not today's.
  const vatRate = input.withVat ? await getTaxRate(session.tenantId, "vat", input.noteDate) : 0;

  // As on a purchase invoice, the treatment is kept only on a VAT return and only when it is not simply taxable.
  const entered = input.lines
    .filter((l) => l.quantity > 0 && l.rate > 0)
    .map((l): PurchaseLineItem => {
      const { taxTreatment, ...rest } = l;
      return input.withVat && taxTreatment && taxTreatment !== "taxable" ? { ...rest, taxTreatment } : rest;
    });
  if (entered.length === 0) throw new Error("Add at least one line with a rate and quantity");
  if (typed && entered.some((l) => l.itemId)) throw new Error("Track COGS is off, so lines are typed as text. To send back goods held in stock, choose the option for old stock items.");
  const validLines = typed ? await withPurchaseGroup(session.tenantId, entered) : entered;
  if (!tracking && keepStock && validLines.some((l) => !l.itemId)) throw new Error("Choose the stock item on every line of a return of old stock items");
  await assertItemsUsable(session.tenantId, validLines);
  await assertInventoryDate(session.tenantId, input.noteDate, validLines, { keepStock });

  // You can't send back more than you hold — on that date, and from then on.
  await assertStockTimeline(session.tenantId, { add: validLines.map((l) => ({ itemId: l.itemId, date: input.noteDate, quantity: -l.quantity })), keepStock });

  const computed = validLines.map((l) => computeLine(l, lineVatRate("vat", l.taxTreatment, vatRate)));
  const subtotal = round2(computed.reduce((s, c) => s + c.taxable, 0));
  const taxAmount = round2(computed.reduce((s, c) => s + c.vat, 0));
  const total = round2(subtotal + taxAmount);

  // Typed lines may name the project the original cost was on: the credit then comes off that project's cost.
  if (typed) await resolveLineProjects(session.tenantId, validLines);
  const apId = await getOrCreateSupplierPayableAccountId(session.tenantId, input.vendorId);
  // What the goods were booked to comes off: the group of each typed line, otherwise Inventory.
  const inventory = typed ? null : await findControlAccount(session.tenantId, ["1200"], "Inventory");
  if (!typed && !inventory) throw new Error("No Inventory account found — add one to the Chart of Accounts first");
  // Without a VAT registration the VAT on the original purchase was part of the cost, so it comes back off the same account.
  const claimable = await inputVatClaimable(session.tenantId);
  let taxReceivableId: string | null = null;
  if (taxAmount > 0 && claimable) {
    const tax = await findControlAccount(session.tenantId, ["1300"], "Tax Receivable");
    if (!tax) throw new Error("No Tax Receivable account found — add one to the Chart of Accounts first");
    taxReceivableId = tax.id;
  }

  const [note] = await db
    .insert(purchaseReturns)
    .values({
      tenantId: session.tenantId,
      vendorId: input.vendorId,
      noteNumber,
      noteDate: input.noteDate,
      lineItems: validLines,
      subtotal: subtotal.toFixed(2),
      taxAmount: taxAmount.toFixed(2),
      total: total.toFixed(2),
    })
    .returning();

  let stockApplied = false;
  try {
    // The goods go out of stock, and Inventory is credited with what they were returned for — the same amount is taken off the
    // items' stock value, so the two stay equal.
    const creditTotal = taxReceivableId ? subtotal : total;
    const values = allocateProportional(creditTotal, computed.map((c) => (taxReceivableId ? c.taxable : c.taxable + c.vat)));
    await moveStock(
      session.tenantId,
      { type: "purchase_return", date: input.noteDate, sourceType: "purchase_return", sourceId: note.id, userId: session.userId },
      validLines.map((l, i) => ({ itemId: l.itemId, quantity: -l.quantity, value: values[i] })),
      { allowNegative: false, keepStock }
    );
    stockApplied = true;
    const lines: PostLineInput[] = [
      { accountId: apId, debitAmount: total, description: `Credit note ${noteNumber}` },
    ];
    // Typed lines: one credit for each group and project they name. Stock items come off Inventory, with no project.
    const credits = new Map<string, { accountId: string; project: string | null; amount: number }>();
    validLines.forEach((l, i) => {
      const project = typed ? l.projectId || null : null;
      const accountId = inventory?.id ?? (l.categoryId as string);
      const key = `${accountId}|${project ?? ""}`;
      credits.set(key, { accountId, project, amount: round2((credits.get(key)?.amount ?? 0) + (taxReceivableId ? computed[i].taxable : computed[i].taxable + computed[i].vat)) });
    });
    for (const { accountId, project, amount } of credits.values()) lines.push({ accountId, creditAmount: amount, ...(project ? { projectId: project } : {}), description: `Purchase return ${noteNumber}` });
    if (taxAmount > 0 && taxReceivableId) lines.push({ accountId: taxReceivableId, creditAmount: taxAmount, description: `Tax on purchase return ${noteNumber}` });
    await postJournalEntry({
      tenantId: session.tenantId,
      entryDate: input.noteDate,
      sourceType: "purchase_return",
      sourceId: note.id,
      referenceNumber: noteNumber,
      memo: `Purchase return ${noteNumber}`,
      createdBy: session.userId,
      lines,
    });
  } catch (e) {
    // Nothing was booked, so don't leave the document behind without its accounting.
    if (stockApplied) await unwindStock(session.tenantId, { date: input.noteDate, sourceType: "purchase_return", sourceId: note.id, userId: session.userId }, { allowNegative: true }).catch(() => {});
    await db.delete(purchaseReturns).where(eq(purchaseReturns.id, note.id));
    throw e;
  }

  refresh();
  await recalculateAfter(session.tenantId, validLines.map((l) => l.itemId), session.userId, `Purchase return ${noteNumber}`);
}

/** Voids a credit note: reverses what it posted and puts the goods back into stock. */
/** The details of one credit note for the pop-up on its row. */
export async function getPurchaseReturnDetail(noteId: string): Promise<DocumentDetailView> {
  const session = await requireTenantSession();
  if (!can(session, "purchases", "view")) throw new Error("Not permitted");
  const detail = await purchaseReturnDetail(session.tenantId, noteId);
  if (!detail) throw new Error("Credit note not found");
  return { ...detail, canEdit: false, canVoid: can(session, "purchases", "void"), canPay: false };
}

export async function voidPurchaseReturn(formData: FormData) {
  const session = await requireTenantSession();
  if (!can(session, "purchases", "void")) throw new Error("Not permitted");

  const id = String(formData.get("noteId"));
  const [note] = await db
    .select()
    .from(purchaseReturns)
    .where(and(eq(purchaseReturns.id, id), eq(purchaseReturns.tenantId, session.tenantId)))
    .limit(1);
  if (!note) throw new Error("Credit note not found");
  if (note.status === "void") throw new Error("Credit note is already void");

  await reverseAllActiveEntriesForSource(session.tenantId, note.id, session.userId, `Void of credit note ${note.noteNumber}`);
  await unwindStock(session.tenantId, { date: todayIso(), sourceType: "purchase_return", sourceId: note.id, userId: session.userId });
  await db.update(purchaseReturns).set({ status: "void" }).where(eq(purchaseReturns.id, id));
  await resettleParty(session.tenantId, "supplier", note.vendorId);
  refresh();
  await recalculateAfter(session.tenantId, ((note.lineItems ?? []) as { itemId?: string | null }[]).map((l) => l.itemId), session.userId, `Void of credit note ${note.noteNumber}`);
}
