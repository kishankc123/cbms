import { guardView } from "@/components/page-guard";
import { FiscalYearNote } from "@/components/fiscal-year-note";
import { listExpenses } from "@/lib/expenses/expense-list";
import { getCashBankAccounts } from "@/lib/ledger/cash-bank-accounts";
import { getExpenseCategoryAccounts } from "@/lib/ledger/expense-accounts";
import { EXPENSE_LIST, parseListQuery, type ListParams } from "@/lib/list-query";
import { getListView } from "@/lib/list-view";
import { listVendorNames } from "@/lib/purchases/form-data";
import { requireTenantSession, can } from "@/lib/session";
import { getExpenseTaxDefaults } from "./actions";
import { ExpensesWorkspace } from "./expenses-workspace";

export default async function ExpensesPage({ searchParams }: { searchParams: Promise<ListParams> }) {
  const denied = await guardView("expenses");
  if (denied) return denied;
  const session = await requireTenantSession();

  // The list and its totals follow the fiscal year picked in the top bar.
  const { view, yearCode, savedSize } = await getListView(session);
  const query = parseListQuery(EXPENSE_LIST, await searchParams, savedSize);
  const [list, vendors, categoryAccounts, cashBankAccounts, taxDefaults] = await Promise.all([
    listExpenses(session.tenantId, query, view),
    listVendorNames(session.tenantId),
    getExpenseCategoryAccounts(session.tenantId),
    getCashBankAccounts(session.tenantId),
    getExpenseTaxDefaults(),
  ]);

  return (
    <ExpensesWorkspace
      canImport={can(session, "expense_import", "create")}
      canCreate={can(session, "expenses", "create")}
      list={list}
      query={{ ...query, month: list.month, page: list.page }}
      allYears={yearCode === null}
      yearNote={<FiscalYearNote key="year" code={yearCode} hidden={list.hidden} one="expense" many="expenses" />}
      vendors={vendors}
      categoryAccounts={categoryAccounts}
      cashBankAccounts={cashBankAccounts}
      vatRate={taxDefaults.vatRate}
    />
  );
}
