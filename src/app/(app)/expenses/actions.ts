"use server";

import { revalidatePath } from "next/cache";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { expenses, recurringExpenses, payments, paymentAllocations } from "@/db/schema";
import { getCurrentTaxRate } from "@/lib/compliance/tax-rates";
import { tdsRateOn } from "@/lib/compliance/tds-rate";
import { suggestForDescription } from "@/lib/expenses/suggestions";
import { requireTenantSession, can } from "@/lib/session";
import { postJournalEntry, reverseAllActiveEntriesForSource, reverseJournalEntry, type PostLineInput } from "@/lib/ledger/post";
import { assertSettlementAccounts, assertNoLaterPayments } from "@/lib/ledger/account-guards";
import { assertSourceNotReconciled } from "@/lib/ledger/reconciliation-guards";
import { voidExpenseCore } from "@/lib/expenses/void-expense";
import { changeReconciledExpense, isExpenseReconciled, storedExpensePayments, type ReconciledExpenseEdit } from "@/lib/expenses/reconciled-edit";
import { getCashLock, type CashLockInfo } from "@/lib/ledger/cash-reconcile";
import { isOrgAdmin } from "@/lib/roles";
import { expenseDetail, type DocumentDetailView } from "@/lib/ledger/document-detail";
import { assertPeriodOpen } from "@/lib/compliance/period-lock";
import { resolveProjectTag } from "@/lib/projects/tags";
import { applySplitToLines, loadSplits, replaceSplits, resolveSplits } from "@/lib/projects/splits";
import { allocateByAmount, splitProblem, type CostSplit } from "@/lib/projects/rules";

import { getOrCreateExpensePayableAccount, expenseSupplierAccountId } from "@/lib/ledger/expense-accounts";
import { withPaymentNumber } from "@/lib/payment-number";
import { resolvePaymentMode } from "@/lib/payment-modes";
import {
  assertSupplierIfUnpaid,
  buildPostingLines,
  computeExpenseTotals,
  createExpenseCore,
  tdsHeadForExpense,
  validateExpenseInput,
  type ExpenseBillType,
  type ExpenseInput,
  type ExpensePaymentLine,
  type ExpenseTaxTreatment,
} from "@/lib/expenses/expense-records";

import { todayIso } from "@/lib/calendar";
import { allExpenses, type ExpenseRow } from "@/lib/expenses/expense-list";
import { EXPENSE_LIST, parseListQuery, type ListParams } from "@/lib/list-query";
import { getListView } from "@/lib/list-view";
const round2 = (n: number) => Math.round(n * 100) / 100;

export type { ExpenseTaxTreatment, ExpensePaymentLine, ExpenseBillType, ExpenseInput } from "@/lib/expenses/expense-records";

// One expense per Save. The writing itself is shared with Import Expenses (lib/expenses/expense-records.ts).
export async function createExpense(input: ExpenseInput) {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "create")) throw new Error("Not permitted");
  const { warnings, expenseNumber } = await createExpenseCore({ tenantId: session.tenantId, userId: session.userId }, input);

  revalidatePath("/expenses");
  revalidatePath("/dashboard");
  revalidatePath("/journal");

  return { warnings, expenseNumber };
}

/** The details of one expense for its pop-up, with what this person may do with it. */
export async function getExpenseDetail(expenseId: string): Promise<DocumentDetailView> {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "view")) throw new Error("Not permitted");
  const detail = await expenseDetail(session.tenantId, expenseId);
  if (!detail) throw new Error("Expense not found");
  return { ...detail, canEdit: can(session, "expenses", "edit"), canVoid: can(session, "expenses", "void"), canPay: can(session, "expenses", "edit") };
}

/**
 * `detailsOnly`: the amounts can't change (payments were recorded against it in Payments, or it has been reconciled).
 * `reconciled`: a line of it was matched to a bank statement or ticked in a cash reconciliation: the date, amounts and payment accounts are locked, and the category, supplier and details can still change.
 * `laterPayments`: payments were recorded against it in Payments, so its supplier can't change.
 * `cashLock`: set when its cash line was ticked in a cash reconciliation (the banner, and who can unlock it).
 */
export type ExpenseEditData = ExpenseInput & { expenseId: string; expenseNumber: string; detailsOnly: boolean; reconciled: boolean; laterPayments: boolean; cashLock: CashLockInfo | null };

export async function getExpenseForEdit(expenseId: string): Promise<ExpenseEditData> {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "edit")) throw new Error("Not permitted");

  const [expense] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.tenantId, session.tenantId)))
    .limit(1);
  if (!expense) throw new Error("Expense not found");
  if (expense.status === "void") throw new Error("A void expense can't be edited");
  const cashLockRaw = await getCashLock(session.tenantId, expenseId);
  const cashLock = cashLockRaw ? { ...cashLockRaw, canUnlock: isOrgAdmin(session.role) && can(session, "bank_reconciliation", "edit") } : null;
  const laterPayments = await assertNoLaterPayments(session.tenantId, "expense", expenseId, "expense").then(() => false, () => true);
  const reconciled = Boolean(cashLock) || (await isExpenseReconciled(session.tenantId, expenseId));
  const detailsOnly = reconciled || laterPayments;

  const payments = await storedExpensePayments(session.tenantId, expense);
  const projectSplits = await loadSplits(session.tenantId, expense.id);

  return {
    expenseId: expense.id,
    expenseNumber: expense.expenseNumber,
    expenseDate: expense.expenseDate,
    categoryAccountId: expense.categoryAccountId,
    vendorId: expense.vendorId,
    description: expense.description ?? "",
    invoiceNumber: expense.invoiceNumber ?? "",
    invoiceDate: expense.invoiceDate ?? "",
    dueDate: expense.dueDate ?? "",
    billType: expense.billType as ExpenseBillType,
    billAvailable: expense.billAvailable ?? true,
    taxTreatment: expense.taxTreatment as ExpenseTaxTreatment,
    taxableAmount: Number(expense.taxableAmount),
    vatAmount: Number(expense.vatAmount),
    tdsAmount: Number(expense.tdsAmount),
    otherTaxAmount: Number(expense.otherTaxAmount),
    payments,
    projectId: expense.projectId,
    projectSplits: projectSplits.length > 0 ? projectSplits : null,
    detailsOnly,
    reconciled,
    laterPayments,
    cashLock,
  };
}

export type UpdateExpenseInput = ExpenseInput & { expenseId: string };

export async function updateExpense(input: UpdateExpenseInput) {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "edit")) throw new Error("Not permitted");

  const [existing] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, input.expenseId), eq(expenses.tenantId, session.tenantId)))
    .limit(1);
  if (!existing) throw new Error("Expense not found");
  if (existing.status === "void") throw new Error("Cannot edit a void expense");
  // Payments made when the expense was entered are part of it and are edited with it; payments recorded later in
  // Payments are not — void those first (or change only the details).
  await assertNoLaterPayments(session.tenantId, "expense", input.expenseId, "expense");

  await validateExpenseInput(session.tenantId, input, input.expenseId);
  const totals = computeExpenseTotals(input);
  assertSupplierIfUnpaid(input.vendorId, totals);
  // Checked before anything is reversed, like the rest. Left out, the split an expense has stays, in the same proportions on the new amount.
  const before = await loadSplits(session.tenantId, input.expenseId);
  let splits: CostSplit[] | null = null;
  if (input.projectSplits === undefined) {
    if (before.length > 0) {
      const parts = allocateByAmount(totals.subtotal, before.map((s) => s.amount));
      splits = before.map((s, i) => ({ projectId: s.projectId, amount: parts[i] })).filter((s) => s.amount > 0);
    }
  } else if (input.projectSplits && input.projectSplits.length > 0) {
    splits = await resolveSplits(session.tenantId, input.projectSplits, before);
    const problem = splitProblem(totals.subtotal, splits);
    if (problem) throw new Error(problem);
  }
  const projectId = splits ? null : await resolveProjectTag(session.tenantId, input.projectId, before.length > 0 ? undefined : existing.projectId);
  // Both the new date and today (the reversal's date) must be open — checked before anything is reversed, so a
  // closed period can't leave the expense half-edited.
  await assertPeriodOpen(session.tenantId, input.expenseDate);
  await assertPeriodOpen(session.tenantId, todayIso());

  // An expense that came from a recurring expense and has no supplier stays on that recurring expense's own account.
  const [recurring] = existing.payableAccountId && !input.vendorId ? await db.select({ id: recurringExpenses.id }).from(recurringExpenses).where(and(eq(recurringExpenses.tenantId, session.tenantId), eq(recurringExpenses.payableAccountId, existing.payableAccountId))).limit(1) : [];
  const payableAccountId = recurring ? existing.payableAccountId : await expenseSupplierAccountId(session.tenantId, input.vendorId);
  await reverseAllActiveEntriesForSource(session.tenantId, input.expenseId, session.userId, `Edit of expense ${existing.expenseNumber}`);

  await db
    .update(expenses)
    .set({
      expenseDate: input.expenseDate,
      categoryAccountId: input.categoryAccountId,
      vendorId: input.vendorId,
      payableAccountId,
      description: input.description.trim() || null,
      invoiceNumber: input.invoiceNumber.trim() || null,
      invoiceDate: input.invoiceDate || null,
      dueDate: input.dueDate || null,
      billType: input.billType,
      ...(input.billAvailable !== undefined ? { billAvailable: input.billAvailable } : {}),
      taxTreatment: input.taxTreatment,
      taxableAmount: totals.subtotal.toFixed(2),
      vatAmount: totals.vatAmount.toFixed(2),
      tdsAmount: totals.tdsAmount.toFixed(2),
      tdsHeadKey: await tdsHeadForExpense(session.tenantId, input.categoryAccountId, totals.tdsAmount),
      otherTaxAmount: totals.otherTaxAmount.toFixed(2),
      subtotal: totals.subtotal.toFixed(2),
      total: totals.total.toFixed(2),
      amountPayable: totals.amountPayable.toFixed(2),
      amountPaid: totals.paid.toFixed(2),
      status: totals.status,
      projectId,
    })
    .where(eq(expenses.id, input.expenseId));
  await replaceSplits(session.tenantId, input.expenseId, splits);

  const built = await buildPostingLines(session.tenantId, existing.expenseNumber, input.categoryAccountId, totals, input.payments, payableAccountId);
  const lines = splits ? applySplitToLines(built, input.categoryAccountId, splits) : built;
  await postJournalEntry({
    tenantId: session.tenantId,
    entryDate: input.expenseDate,
    sourceType: "expense",
    sourceId: input.expenseId,
    referenceNumber: existing.expenseNumber,
    memo: `Expense ${existing.expenseNumber} (edited)`,
    createdBy: session.userId,
    lines,
    projectId,
  });

  revalidatePath("/expenses");
  revalidatePath("/dashboard");
  revalidatePath("/journal");
}

/**
 * Editing an expense that has been reconciled: its date, amounts and payment accounts stay as they were, and the category, supplier, description and invoice
 * details can change. Moving the category or supplier is recorded as a small entry, with the reason.
 */
export async function updateReconciledExpense(input: ReconciledExpenseEdit) {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "edit")) throw new Error("Not permitted");
  const result = await changeReconciledExpense(session.tenantId, session.userId, input);
  revalidatePath("/expenses");
  revalidatePath("/dashboard");
  revalidatePath("/journal");
  revalidatePath("/suppliers");
  return result;
}

export type ExpenseDetailsInput = { expenseId: string; description: string; invoiceNumber: string; invoiceDate: string; dueDate: string; billAvailable?: boolean };

/**
 * Changes the parts of an expense that don't touch the books — description, the supplier's invoice number and dates,
 * whether the bill is in hand — so it works on any expense, including ones that have payments recorded against them.
 */
export async function updateExpenseDetails(input: ExpenseDetailsInput) {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "edit")) throw new Error("Not permitted");

  const [existing] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, input.expenseId), eq(expenses.tenantId, session.tenantId)))
    .limit(1);
  if (!existing) throw new Error("Expense not found");
  if (existing.status === "void") throw new Error("A void expense can't be edited");

  const invoiceNumber = input.invoiceNumber.trim();
  if (input.dueDate && input.dueDate < (input.invoiceDate || existing.expenseDate)) throw new Error("The due date can't be before the invoice date");
  if (invoiceNumber && existing.vendorId) {
    const same = await db
      .select({ id: expenses.id })
      .from(expenses)
      .where(and(eq(expenses.tenantId, session.tenantId), eq(expenses.vendorId, existing.vendorId), eq(expenses.invoiceNumber, invoiceNumber), ne(expenses.status, "void")));
    if (same.some((e) => e.id !== existing.id)) throw new Error(`Invoice ${invoiceNumber} has already been recorded for this supplier`);
  }

  await db
    .update(expenses)
    .set({
      description: input.description.trim() || null,
      invoiceNumber: invoiceNumber || null,
      invoiceDate: input.invoiceDate || null,
      dueDate: input.dueDate || null,
      ...(input.billAvailable !== undefined ? { billAvailable: input.billAvailable } : {}),
    })
    .where(eq(expenses.id, input.expenseId));

  revalidatePath("/expenses");
  revalidatePath("/dashboard");
}

// Settles some or all of an expense's outstanding Expense Payable balance —
// a separate "payment"-sourced entry, never touching the expense category
// account, so paying an expense never creates a second expense.
export async function recordExpensePayment(input: { expenseId: string; payments: ExpensePaymentLine[]; paymentDate?: string }) {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "edit")) throw new Error("Not permitted");

  const [expense] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, input.expenseId), eq(expenses.tenantId, session.tenantId)))
    .limit(1);
  if (!expense) throw new Error("Expense not found");
  if (expense.status === "void") throw new Error("Cannot record a payment against a void expense");

  const paymentDate = input.paymentDate || todayIso();
  if (paymentDate > todayIso()) throw new Error("The payment date can't be in the future");
  if (paymentDate < expense.expenseDate) throw new Error("The payment date can't be before the expense date");

  const remaining = round2(Number(expense.amountPayable) - Number(expense.amountPaid));
  const paidNow = round2(input.payments.filter((p) => p.accountId && p.amount > 0).reduce((s, p) => s + p.amount, 0));
  if (paidNow <= 0) throw new Error("Enter at least one payment amount");
  if (paidNow > remaining + 0.004) throw new Error("Payment exceeds the outstanding balance");

  await assertSettlementAccounts(session.tenantId, input.payments.filter((p) => p.amount > 0).map((p) => p.accountId));
  await assertPeriodOpen(session.tenantId, paymentDate);

  const owedOn = expense.payableAccountId ?? (await getOrCreateExpensePayableAccount(session.tenantId)).id;
  const lines: PostLineInput[] = [
    { accountId: owedOn, debitAmount: paidNow, description: `Payment for expense ${expense.expenseNumber}` },
  ];
  for (const p of input.payments.filter((p) => p.accountId && p.amount > 0)) {
    lines.push({ accountId: p.accountId, paymentModeId: p.modeId, creditAmount: round2(p.amount), description: `Payment for expense ${expense.expenseNumber}` });
  }

  const entry = await postJournalEntry({
    tenantId: session.tenantId,
    entryDate: paymentDate,
    sourceType: "payment",
    sourceId: expense.id,
    referenceNumber: expense.expenseNumber,
    memo: `Payment for expense ${expense.expenseNumber}`,
    createdBy: session.userId,
    lines,
  });

  // The entry is posted; if recording it on the expense fails, take the entry back so the books stay consistent.
  try {
    const newPaid = round2(Number(expense.amountPaid) + paidNow);
    const newStatus = newPaid >= Number(expense.amountPayable) ? "paid" : "partially_paid";
    await db.update(expenses).set({ amountPaid: newPaid.toFixed(2), status: newStatus }).where(eq(expenses.id, expense.id));

    const primaryLine = input.payments.filter((p) => p.accountId && p.amount > 0)[0];
    const mode = await resolvePaymentMode(session.tenantId, primaryLine.modeId, primaryLine.accountId);
    const [paymentRow] = await withPaymentNumber(session.tenantId, "money_out", (paymentNumber) =>
      db
      .insert(payments)
      .values({
        tenantId: session.tenantId,
        paymentNumber,
        direction: "money_out",
        paymentType: "expense_payment",
        paymentDate,
        partyType: expense.vendorId ? "supplier" : expense.payeeName ? "other" : "none",
        vendorId: expense.vendorId,
        partyOtherName: expense.vendorId ? null : expense.payeeName,
        accountId: primaryLine.accountId,
        paymentMethod: mode.paymentMethod,
        paymentModeId: mode.paymentModeId,
        paymentModeName: mode.paymentModeName,
        referenceNumber: expense.expenseNumber,
        amount: paidNow.toFixed(2),
        description: `Payment for expense ${expense.expenseNumber}`,
        status: "posted",
        origin: "standalone",
        journalEntryId: entry.id,
        createdBy: session.userId,
        postedBy: session.userId,
        postedAt: new Date(),
      })
      .returning()
    );
    await db.insert(paymentAllocations).values({ paymentId: paymentRow.id, targetType: "expense", targetId: expense.id, allocatedAmount: paidNow.toFixed(2) });
  } catch (e) {
    await db.update(expenses).set({ amountPaid: expense.amountPaid, status: expense.status }).where(eq(expenses.id, expense.id));
    await reverseJournalEntry(session.tenantId, entry.id, session.userId, "Rolled back — payment could not be recorded").catch(() => {});
    throw e;
  }

  revalidatePath("/expenses");
  revalidatePath("/payments");
  revalidatePath("/dashboard");
  revalidatePath("/journal");
}

export async function voidExpense(formData: FormData) {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "void")) throw new Error("Not permitted");

  await voidExpenseCore(session.tenantId, session.userId, String(formData.get("expenseId")));

  revalidatePath("/expenses");
  revalidatePath("/payments");
  revalidatePath("/dashboard");
  revalidatePath("/journal");
}

// A starting suggestion only, shown before the expense date is finalized — the accountant can always change the
// VAT/TDS amount by hand, so this is not the source of what actually gets posted.
/** Every expense the list is showing, on all its pages and in its order, for the export. Takes the list's address. */
export async function getExpensesForExport(params: ListParams): Promise<ExpenseRow[]> {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "view")) throw new Error("Not permitted");
  return allExpenses(session.tenantId, parseListQuery(EXPENSE_LIST, params), (await getListView(session)).view);
}

export async function getExpenseTaxDefaults() {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "view")) throw new Error("Not permitted");
  return { vatRate: await getCurrentTaxRate(session.tenantId, "vat") };
}

/** The rate of a TDS heading on a given date (0 when none is published), for the Expense form: by the supplier's business type where the heading asks for it. */
/** What the typed description meant last time (category, date, amount), for the new-expense form. Nothing is saved or filled in by this. */
export async function suggestExpense(description: string) {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "create")) throw new Error("Not permitted");
  return suggestForDescription(session.tenantId, typeof description === "string" ? description : "");
}

/** The rate of a TDS heading on a given date (0 when none is published), for the Expense form: by the supplier's business type where the heading asks for it. */
export async function getTdsRateOn(headKey: string, date: string, vendorId?: string | null) {
  const session = await requireTenantSession();
  if (!can(session, "expenses", "view")) throw new Error("Not permitted");
  return tdsRateOn(session.tenantId, headKey, date, vendorId);
}
