"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Plus, Receipt } from "lucide-react";
import { voidExpense, getExpenseDetail, getExpenseForEdit, getExpensesForExport, type ExpenseEditData } from "./actions";
import { DocumentDetailDialog } from "@/components/document-detail-dialog";
import type { DocumentDetailView } from "@/lib/ledger/document-detail";
import { getReconciledWarningAction } from "../suppliers/reconcile/status-actions";
import { ExpenseFormModal, type InitialExpense } from "./expense-form-modal";
import { RecordExpensePaymentModal } from "./record-expense-payment-modal";
import { RowMenu } from "@/components/row-menu";
import { useProblem } from "@/components/problem-dialog";
import { escapeHtml, printDocument } from "@/lib/print-html";
import { useCalendar } from "@/components/calendar/calendar-provider";
import { DatePicker } from "@/components/calendar/date-picker";
import { D } from "@/components/calendar/date-text";
import { DateDisplayControl, useDateDisplay } from "@/components/calendar/report-dates";
import { exportDateColumns, exportDateHeaders, formatDate, todayIso, type DateDisplayMode } from "@/lib/calendar";
import { Button } from "@/components/ui/button";
import { controlClass, Select } from "@/components/ui/field";
import { Amount, RowActions, SortableTh, Td, Th, Tr } from "@/components/ui/data-table";
import { FilterBar, SearchInput } from "@/components/ui/filters";
import { StatStrip } from "@/components/ui/stat-strip";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { EmptyState } from "@/components/ui/empty-state";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { PagedList } from "@/components/ui/paged-list";
import { useListQuery } from "@/components/ui/use-list-query";
import { EXPENSE_LIST, listParams, type QueryOf } from "@/lib/list-query";
import type { ExpenseList, ExpenseRow } from "@/lib/expenses/expense-list";

type Vendor = { id: string; name: string };
type CategoryAccount = { id: string; code: string; name: string; tdsHeadKey?: string | null };
type CashBankGroup = { id: string; code: string; name: string; children: { id: string; code: string; name: string }[] };

type Query = QueryOf<typeof EXPENSE_LIST>;

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "unpaid", label: "Unpaid" },
  { value: "partially_paid", label: "Partially paid" },
  { value: "paid", label: "Paid" },
  { value: "void", label: "Void" },
];

const fmt = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2 });

// How the expense was paid: the mode of each payment (Cash, Fonepay, ...). A void expense says so; one with nothing paid yet says Unpaid.
function paidBy(e: ExpenseRow) {
  if (e.status === "void") return "Void";
  return e.modes.length > 0 ? e.modes.join(", ") : "Unpaid";
}

// The status badge: what is owed and whether it is late.
function badgeOf(e: ExpenseRow, today: string): { tone: StatusTone; label: string } {
  if (e.status === "void") return { tone: "neutral", label: "Void" };
  if (e.status === "paid") return { tone: "success", label: "Paid" };
  if (e.dueDate && e.dueDate < today) return { tone: "critical", label: "Overdue" };
  return e.status === "partially_paid" ? { tone: "pending", label: "Partially paid" } : { tone: "action", label: "Unpaid" };
}

/** One page of the expenses. What is shown (month, search, filters, order, page) is kept in the address and read by the server. */
export function ExpensesTable({
  list,
  query,
  allYears,
  vendors,
  categoryAccounts,
  cashBankAccounts,
  vatRate,
  newOpen,
  onNew,
  onNewClose,
}: {
  list: ExpenseList;
  query: Query;
  /** Every fiscal year is being shown. */
  allYears: boolean;
  vendors: Vendor[];
  categoryAccounts: CategoryAccount[];
  cashBankAccounts: CashBankGroup[];
  vatRate: number;
  /** The "New expense" form is opened from the page header (or the empty list). */
  newOpen: boolean;
  onNew: () => void;
  onNewClose: () => void;
}) {
  const [exportDates, setExportDates] = useDateDisplay();
  const [editData, setEditData] = useState<InitialExpense | null>(null);
  const router = useRouter();
  const calendar = useCalendar();
  const ask = useConfirm();
  const { report, dialog } = useProblem();
  const [payingRow, setPayingRow] = useState<ExpenseRow | null>(null);
  // The details pop-up of a row: opened by a tap, a double-tap or a swipe.
  const [viewingRow, setViewingRow] = useState<ExpenseRow | null>(null);
  const [detail, setDetail] = useState<DocumentDetailView | null>(null);
  async function openView(e: ExpenseRow) {
    setViewingRow(e);
    try {
      setDetail(await getExpenseDetail(e.id));
    } catch (err) {
      setViewingRow(null);
      report(err instanceof Error ? err.message : "Could not open the expense", null);
    }
  }
  function closeView() {
    setViewingRow(null);
    setDetail(null);
  }

  const { q, show, navigating, search, typeSearch, filtering, clearFilters, toggleSort, dirOf } = useListQuery(EXPENSE_LIST, query);
  const today = useMemo(() => todayIso(), []);
  const [exporting, setExporting] = useState(false);

  // The export holds every expense that matches, not only the page shown.
  async function exportAll() {
    setExporting(true);
    try {
      exportCsv(await getExpensesForExport(Object.fromEntries(listParams(EXPENSE_LIST, q))), exportDates);
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not export the expenses", null);
    } finally {
      setExporting(false);
    }
  }

  async function openEdit(id: string) {
    try {
      const data = await getExpenseForEdit(id);
      setEditData(toInitial(data));
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not open the expense for editing", null);
    }
  }

  async function voidRow(row: ExpenseRow) {
    const warning = await getReconciledWarningAction({ kind: "expense", id: row.id }).catch(() => null);
    if (!(await ask(`Void expense ${row.expenseNumber}? Its accounting entries will be reversed.${warning ? `\n\n${warning}` : ""}`, { danger: true, confirmLabel: "Void" }))) return;
    const fd = new FormData();
    fd.set("expenseId", row.id);
    try {
      await voidExpense(fd);
      router.refresh();
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not void the expense", null);
    }
  }

  // Prints this one expense (not the page behind it).
  function printExpense(e: ExpenseRow) {
    const row = (label: string, value: string) => `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`;
    const amount = (label: string, value: number, cls = "") => `<tr class="${cls}"><th>${escapeHtml(label)}</th><td class="num">${escapeHtml(fmt(value))}</td></tr>`;
    printDocument(
      `Expense ${e.expenseNumber}`,
      `<h1>Expense ${escapeHtml(e.expenseNumber)}</h1><div class="sub">${escapeHtml(formatDate(e.expenseDate, calendar))}</div>
       <table>${row("Supplier", e.payee)}${row("Category", e.category)}${row("Description", e.description || "—")}${row("Status", e.status.replace("_", " "))}</table>
       <table>${amount("Net amount", e.subtotal)}${amount("Tax", e.tax)}${amount("Total", e.total, "total")}${amount("Amount paid", e.amountPaid)}${amount("Still to pay", Math.max(e.amountPayable - e.amountPaid, 0))}</table>`
    );
  }

  const { summary } = list;

  return (
    <div className="space-y-4">
      <StatStrip
        items={[
          { label: "Total expenses", value: fmt(summary.total) },
          { label: "Unpaid", value: fmt(summary.unpaid), tone: summary.unpaid > 0.005 ? "warning" : "default" },
          { label: "Paid", value: fmt(summary.paid) },
          { label: "Overdue", value: fmt(summary.overdue), tone: summary.overdue > 0.005 ? "danger" : "default" },
        ]}
      />

      <FilterBar>
        <SearchInput value={search} onChange={typeSearch} placeholder="Search supplier or expense #" />
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-2">From</span>
          <DatePicker value={q.from} onChange={(from) => show({ from })} className={`${controlClass} w-40`} />
          <span className="text-xs text-ink-2">To</span>
          <DatePicker value={q.to} onChange={(to) => show({ to })} className={`${controlClass} w-40`} />
        </div>
        <Select aria-label="Category" value={q.pickId} onChange={(e) => show({ pickId: e.target.value })} className="w-44">
          <option value="">All categories</option>
          {categoryAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} — {a.name}
            </option>
          ))}
        </Select>
        <Select aria-label="Status" value={q.state} onChange={(e) => show({ state: e.target.value as Query["state"] })} className="w-36">
          {STATUS_OPTIONS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </Select>
        {filtering && (
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            Clear filters
          </Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <DateDisplayControl label="Export dates" value={exportDates} onChange={setExportDates} />
          <Button icon={<Download size={14} />} disabled={exporting || list.matching === 0} onClick={() => void exportAll()}>
            {exporting ? "Exporting…" : "Export"}
          </Button>
        </div>
      </FilterBar>

      <PagedList
        list={list}
        size={query.size}
        month={q.month}
        allYears={allYears}
        navigating={navigating}
        one="expense"
        many="expenses"
        onChange={show}
        empty={
          list.year.count === 0 ? (
            <EmptyState icon={Receipt} title="No expenses yet" description="Record what the business spends and it will be listed here." action={<Button variant="primary" icon={<Plus size={14} />} onClick={onNew}>New expense</Button>} />
          ) : (
            <EmptyState icon={Receipt} title="No expenses match" description="Try a different search, or clear the filters." action={<Button onClick={clearFilters}>Clear filters</Button>} />
          )
        }
      >
        <thead>
          <Tr className="hover:bg-transparent">
            <SortableTh direction={dirOf("number")} onSort={() => toggleSort("number")}>
              Expense #
            </SortableTh>
            <SortableTh direction={dirOf("date")} onSort={() => toggleSort("date")}>
              Date
            </SortableTh>
            <Th>Supplier</Th>
            <SortableTh direction={dirOf("category")} onSort={() => toggleSort("category")}>
              Category
            </SortableTh>
            <Th>Description</Th>
            <SortableTh align="right" direction={dirOf("net")} onSort={() => toggleSort("net")}>
              Net amount
            </SortableTh>
            <Th align="right">Tax</Th>
            <SortableTh align="right" direction={dirOf("total")} onSort={() => toggleSort("total")}>
              Total
            </SortableTh>
            <Th>Mode of payment</Th>
            <Th>Status</Th>
            <Th className="w-10" />
          </Tr>
        </thead>
        <tbody>
          {list.rows.map((e) => {
            const badge = badgeOf(e, today);
            return (
              <Tr key={e.id} clickable selected={viewingRow?.id === e.id} onClick={() => void openView(e)}>
                <Td className="font-mono text-xs">{e.expenseNumber}</Td>
                <Td className="whitespace-nowrap">
                  <D value={e.expenseDate} />
                </Td>
                <Td className="max-w-48 truncate whitespace-nowrap">{e.payee}</Td>
                <Td className="max-w-56 truncate text-ink-2">{e.category}</Td>
                <Td className="max-w-48 truncate text-ink-2">{e.description || "—"}</Td>
                <Td numeric>
                  <Amount value={e.subtotal} />
                </Td>
                <Td numeric>
                  <Amount value={e.tax} />
                </Td>
                <Td numeric className="font-medium">
                  <Amount value={e.total} />
                </Td>
                <Td className="text-ink-2">{e.status !== "void" && e.modes.length ? e.modes.join(", ") : "—"}</Td>
                <Td>
                  <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                </Td>
                <Td className="whitespace-nowrap" onClick={(ev) => ev.stopPropagation()}>
                  <RowActions>
                    <RowMenu
                      onOpen={() => void openView(e)}
                      items={[
                        { label: "View", onClick: () => void openView(e) },
                        { label: "Edit", onClick: () => openEdit(e.id), hidden: e.status === "void" },
                        { label: "Record payment", onClick: () => setPayingRow(e), hidden: !(e.status === "unpaid" || e.status === "partially_paid") },
                        { label: "Print", onClick: () => printExpense(e) },
                        { label: "Void", onClick: () => voidRow(e), danger: true, hidden: e.status === "void" },
                      ]}
                    />
                  </RowActions>
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </PagedList>

      {newOpen && <ExpenseFormModal vendors={vendors} categoryAccounts={categoryAccounts} cashBankAccounts={cashBankAccounts} vatRate={vatRate} onClose={onNewClose} />}

      {editData && <ExpenseFormModal vendors={vendors} categoryAccounts={categoryAccounts} cashBankAccounts={cashBankAccounts} vatRate={vatRate} initial={editData} onClose={() => setEditData(null)} />}

      {payingRow && <RecordExpensePaymentModal expenseId={payingRow.id} expenseNumber={payingRow.expenseNumber} remaining={payingRow.amountPayable - payingRow.amountPaid} cashBankAccounts={cashBankAccounts} onClose={() => setPayingRow(null)} />}

      {viewingRow && detail && (
        <DocumentDetailDialog
          detail={detail}
          badge={badgeOf(viewingRow, today)}
          onClose={closeView}
          actions={[
            { label: "Record payment", primary: true, onClick: () => { closeView(); setPayingRow(viewingRow); }, hidden: !detail.canPay || !(viewingRow.status === "unpaid" || viewingRow.status === "partially_paid") },
            { label: "Edit", onClick: () => { closeView(); void openEdit(viewingRow.id); }, hidden: viewingRow.status === "void" || !detail.canEdit },
            { label: "Print", onClick: () => printExpense(viewingRow) },
            { label: "Void", danger: true, onClick: () => { closeView(); void voidRow(viewingRow); }, hidden: viewingRow.status === "void" || !detail.canVoid },
          ]}
        />
      )}
      {dialog}
    </div>
  );
}

function toInitial(data: ExpenseEditData): InitialExpense {
  return { ...data };
}

function exportCsv(rows: ExpenseRow[], dateMode: DateDisplayMode) {
  const header = ["Expense #", ...exportDateHeaders(dateMode), "Supplier", "Category", "Description", "Net amount", "Tax", "Total", "Mode of payment", "Status"];
  const lines = rows.map((e) =>
    [e.expenseNumber, ...exportDateColumns(dateMode, e.expenseDate), e.payee, e.category, e.description, e.subtotal, e.tax, e.total, paidBy(e), e.status]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
      .join(",")
  );
  const csv = [header.join(","), ...lines].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "expenses.csv";
  a.click();
  URL.revokeObjectURL(url);
}
