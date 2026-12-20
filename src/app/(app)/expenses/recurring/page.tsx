import { guardView } from "@/components/page-guard";
import { eq, asc } from "drizzle-orm";
import { db } from "@/db";
import { vendors, accounts } from "@/db/schema";
import { requireTenantSession } from "@/lib/session";
import { getExpenseCategoryAccounts } from "@/lib/ledger/expense-accounts";
import { getCashBankAccounts } from "@/lib/ledger/cash-bank-accounts";
import { listRecurringExpenses, getRecurringExpenseSummary } from "@/lib/recurring-expenses";
import { todayIso } from "@/lib/calendar";
import { nextOccurrenceFrom } from "@/lib/recurring-expenses/schedule";
import { RecurringExpensesTable, type RecurringExpenseRow } from "./recurring-expenses-table";
import { RecurringEngineRunner } from "./recurring-engine-runner";


export default async function RecurringExpensesPage() {
  const denied = await guardView("recurring_expenses");
  if (denied) return denied;
  const session = await requireTenantSession();

  const [recurringRows, vendorList, categoryAccounts, cashBankAccounts, summary] = await Promise.all([
    listRecurringExpenses(session.tenantId),
    db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(eq(vendors.tenantId, session.tenantId)).orderBy(asc(vendors.name)),
    getExpenseCategoryAccounts(session.tenantId),
    getCashBankAccounts(session.tenantId),
    getRecurringExpenseSummary(session.tenantId, session.calendar, todayIso()),
  ]);

  const categoryLabelById = Object.fromEntries(categoryAccounts.map((a) => [a.id, `${a.code} — ${a.name}`]));
  const missingCategoryIds = [...new Set(recurringRows.map((r) => r.expenseAccountId))].filter((id) => !categoryLabelById[id]);
  if (missingCategoryIds.length > 0) {
    const fallback = await db.select({ id: accounts.id, code: accounts.code, name: accounts.name }).from(accounts).where(eq(accounts.tenantId, session.tenantId));
    for (const a of fallback) if (missingCategoryIds.includes(a.id)) categoryLabelById[a.id] = `${a.code} — ${a.name}`;
  }
  const vendorNameById = Object.fromEntries(vendorList.map((v) => [v.id, v.name]));

  const rows: RecurringExpenseRow[] = recurringRows.map((r) => ({
    id: r.id,
    expenseName: r.expenseName,
    expenseAccountLabel: categoryLabelById[r.expenseAccountId] ?? "—",
    payee: r.vendorId ? (vendorNameById[r.vendorId] ?? "—") : (r.payeeName ?? "—"),
    amount: Number(r.amount),
    frequency: r.frequency,
    priority: r.priority,
    status: r.status,
    // The next one still to come, from what has already been scheduled (not from the start date alone). Only an active recurring expense has one.
    next: r.status === "active" ? nextOccurrenceFrom({ calendar: session.calendar, effectiveFrom: r.effectiveFrom, intervalMonths: r.intervalMonths, recognitionRule: r.recognitionRule, recognitionDay: r.recognitionDay, dueRule: r.dueRule, dueRuleValue: r.dueRuleValue, endDate: r.endDate, stoppedEffectiveDate: r.stoppedEffectiveDate, fromIso: todayIso() }) : null,
    raw: {
      id: r.id,
      expenseName: r.expenseName,
      expenseAccountId: r.expenseAccountId,
      vendorId: r.vendorId,
      payeeName: r.payeeName,
      amount: r.amount,
      frequency: r.frequency,
      intervalMonths: r.intervalMonths,
      recognitionRule: r.recognitionRule,
      recognitionDay: r.recognitionDay,
      dueRule: r.dueRule,
      dueRuleValue: r.dueRuleValue,
      startDate: r.startDate,
      endDate: r.endDate,
      priority: r.priority,
      expectedPaymentAccountId: r.expectedPaymentAccountId,
      expectedPaymentModeId: r.expectedPaymentModeId,
      projectId: r.projectId,
      notes: r.notes,
    },
  }));

  return (
    <>
      <RecurringEngineRunner />
      <RecurringExpensesTable summary={summary} expenses={rows} vendors={vendorList} categoryAccounts={categoryAccounts} cashBankAccounts={cashBankAccounts} />
    </>
  );
}
