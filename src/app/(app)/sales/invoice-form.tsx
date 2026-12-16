"use client";

import { useConfirmYear } from "@/components/fiscal-years-provider";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useWithAdded } from "@/components/quick-add/use-with-added";
import { CustomerSelect } from "@/components/quick-add/pickers";
import { useProblem } from "@/components/problem-dialog";
import { recordSalesBatch, type SalesBillType } from "./actions";
import { PaymentModal } from "./payment-modal";
import { roundMoney, salesLineAmounts } from "@/lib/sales/line-amounts";
import { ConfirmDialog } from "./confirm-dialog";
import { SavedDialog } from "./saved-dialog";
import { DraftBanner, useDraft } from "@/components/use-draft";
import { getPaymentModeOptions } from "@/app/(app)/payment-mode-actions";
import { buildInvoiceNumber } from "@/lib/invoice-number";
import { RevenueAccountSelect } from "@/components/revenue-account-select";
import { useProjectChoices } from "@/components/project-select";

import { DatePicker } from "@/components/calendar/date-picker";
import { todayIso } from "@/lib/calendar";
import { AmountInput } from "@/components/ui/amount-input";
type Customer = { id: string; name: string };
type CashBankGroup = { id: string; code: string; name: string; children: { id: string; code: string; name: string }[] };
type InvoiceNumbering = { prefix: string; suffix: string; format: string; nextSequence: number };
type PaymentLine = { accountId: string; amount: number; modeId?: string | null };

type Row = {
  invoiceDate: string;
  customerId: string;
  grossAmount: string;
  discountAmount: string;
  billType: SalesBillType;
  revenueAccountId: string;
  /** Drafts saved before projects existed have no project. */
  projectId?: string;
  payments: PaymentLine[];
};

const MIN_ROWS = 7;
const DATE_FILL_AHEAD = 5;
const fmt = (n: number) => n.toFixed(2);
const today = () => todayIso();
const emptyRow = (): Row => ({ invoiceDate: "", customerId: "", grossAmount: "", discountAmount: "0", billType: "taxable", revenueAccountId: "", projectId: "", payments: [] });

function computeRow(row: Row, vatRate: number) {
  const gross = parseFloat(row.grossAmount) || 0;
  const discount = parseFloat(row.discountAmount) || 0;
  // Zero-rated bills never carry VAT, regardless of the tenant's registered rate.
  const effectiveVatRate = row.billType === "taxable" ? vatRate : 0;
  return salesLineAmounts(gross, discount, effectiveVatRate);
}

function paymentTotal(row: Row) {
  return row.payments.reduce((s, p) => s + p.amount, 0);
}

// Deliberately excludes invoiceDate: picking a date auto-fills the next few
// rows (see DATE_FILL_AHEAD), and a row that only received that auto-filled
// date — nothing else — shouldn't count as "touched" and block saving.
function isRowTouched(row: Row) {
  return Boolean(row.customerId || (parseFloat(row.grossAmount) || 0) > 0);
}

function isRowComplete(row: Row) {
  return Boolean(row.invoiceDate && (parseFloat(row.grossAmount) || 0) > 0);
}

const cellInputCls =
  "rounded border border-gray-300 bg-white px-1.5 py-1 text-sm focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]";
const calculatedCellCls = "rounded bg-gray-50 px-1.5 py-1 text-sm text-center text-gray-600";

export function InvoiceForm({
  customers: customersProp,
  vatRate,
  cashBankAccounts,
  customerBalances,
  draftKey,
  invoiceNumbering,
  onDirtyChange,
}: {
  customers: Customer[];
  vatRate: number;
  cashBankAccounts: CashBankGroup[];
  customerBalances: Record<string, number>;
  invoiceNumbering: InvoiceNumbering;
  /** Names this person's saved draft; blank rows are not kept. */
  draftKey?: string;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const router = useRouter();
  const [customers, addCustomer] = useWithAdded(customersProp);
  // The Project column appears only when the organization uses projects.
  const projectChoices = useProjectChoices();
  const [rows, setRows] = useState<Row[]>(() => Array.from({ length: MIN_ROWS }, emptyRow));
  // What is typed is kept in this browser as it goes, and offered back after a reload or a lost connection. Invoice numbers are not part of
  // it (they are worked out from the next free number each time), so a restored draft never carries a number that has been used since.
  const draft = useDraft<Row[]>(draftKey ? "cbms-draft:sales-multi:" + draftKey : null, rows, rows.some(isRowTouched));
  function restoreDraft() {
    const saved = draft.restore();
    if (saved) setRows([...saved, ...Array.from({ length: Math.max(MIN_ROWS - saved.length, 0) }, emptyRow)]);
  }
  const [addCount, setAddCount] = useState("1");
  const [paymentRow, setPaymentRow] = useState<number | null>(null);
  const confirmYear = useConfirmYear();
  const [saving, setSaving] = useState(false);
  // Shown after every save, so it is clear the invoices went in.
  const [savedInfo, setSavedInfo] = useState<{ count: number; total: number; paid: number } | null>(null);
  // Payment mode names, for the settlement summary (a payment line keeps only the mode's id).
  const [modes, setModes] = useState<Awaited<ReturnType<typeof getPaymentModeOptions>>>([]);
  // Problems are shown in a dialog that says why; closing it puts the cursor in the row and field that need attention.
  const { report, dialog } = useProblem();
  const [contextMenu, setContextMenu] = useState<{ rowIndex: number; x: number; y: number } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    if (!contextMenu) return;
    function close() {
      setContextMenu(null);
    }
    window.addEventListener("click", close);
    window.addEventListener("keydown", (e) => e.key === "Escape" && close());
    return () => window.removeEventListener("click", close);
  }, [contextMenu]);

  useEffect(() => {
    let live = true;
    getPaymentModeOptions()
      .then((o) => live && setModes(o))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    onDirtyChange?.(rows.some(isRowTouched));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  function updateRow(i: number, field: "invoiceDate" | "customerId" | "grossAmount" | "discountAmount", value: string) {
    setRows((prev) => {
      const next = prev.map((row, idx) => (idx === i ? { ...row, [field]: value } : row));
      if (field === "invoiceDate" && value) {
        for (let j = i + 1; j <= i + DATE_FILL_AHEAD && j < next.length; j++) {
          if (!next[j].invoiceDate) next[j] = { ...next[j], invoiceDate: value };
        }
      }
      return next;
    });
  }

  function updateRowBillType(i: number, value: SalesBillType) {
    setRows((prev) => prev.map((row, idx) => (idx === i ? { ...row, billType: value } : row)));
  }

  function handleDeleteRow(i: number) {
    setRows((prev) => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : prev));
    setContextMenu(null);
  }

  function handleAddRows() {
    const n = Math.max(1, Math.min(100, parseInt(addCount, 10) || 1));
    setRows((prev) => [...prev, ...Array.from({ length: n }, emptyRow)]);
  }

  function performReset() {
    draft.clear();
    setRows(Array.from({ length: MIN_ROWS }, emptyRow));
    setConfirmReset(false);
  }

  function handleRecordPayClick(i: number) {
    if (!isRowComplete(rows[i])) {
      const target = rows[i].invoiceDate ? `[data-field="gross${i}"]` : `#mi-date${i}`;
      return report(`Enter the date and gross amount for row ${i + 1} before recording its payment.`, target);
    }
    setPaymentRow(i);
  }

  function handleConfirmPayment(payments: { accountId: string; amount: number }[], customerId: string) {
    if (paymentRow === null) return;
    setRows((prev) =>
      prev.map((r, idx) => (idx === paymentRow ? { ...r, payments, customerId: customerId || r.customerId } : r))
    );
    setPaymentRow(null);
  }

  async function performSave() {
    const incomplete = rows.findIndex((r) => isRowTouched(r) && !isRowComplete(r));
    if (incomplete >= 0) {
      const target = rows[incomplete].invoiceDate ? `[data-field="gross${incomplete}"]` : `#mi-date${incomplete}`;
      return report(`Row ${incomplete + 1} is missing a date or gross amount — finish or clear it before saving.`, target);
    }
    const validRows = rows.filter(isRowComplete);
    if (validRows.length === 0) return report("Add at least one invoice row before saving.", "#mi-date0");

    if (!(await confirmYear(validRows.map((r) => r.invoiceDate)))) return;
    setSaving(true);
    try {
      await recordSalesBatch({
        rows: validRows.map((r) => ({
          invoiceDate: r.invoiceDate,
          customerId: r.customerId,
          grossAmount: parseFloat(r.grossAmount) || 0,
          discountAmount: parseFloat(r.discountAmount) || 0,
          billType: r.billType,
          revenueAccountId: r.revenueAccountId || null,
          projectId: r.projectId || null,
          payments: r.payments,
        })),
      });
      setSavedInfo({ count: validRows.length, total: validRows.reduce((s, r) => s + computeRow(r, vatRate).total, 0), paid: validRows.reduce((s, r) => s + paymentTotal(r), 0) });
      draft.clear();
      setRows(Array.from({ length: MIN_ROWS }, emptyRow));
      onDirtyChange?.(false);
      router.refresh();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Failed to save";
      // "Row 3: ..." counts the rows being saved; map it back to the row on screen.
      const n = Number(/Row (\d+)/i.exec(message)?.[1]);
      const shownIndex = n ? rows.map((r, i) => (isRowComplete(r) ? i : -1)).filter((i) => i >= 0)[n - 1] : undefined;
      const target =
        shownIndex === undefined
          ? "#mi-date0"
          : /customer/i.test(message)
            ? `[data-field="cust${shownIndex}"]`
            : `[data-field="gross${shownIndex}"]`;
      report(message, target);
    } finally {
      setSaving(false);
    }
  }

  const activeRow = paymentRow !== null ? rows[paymentRow] : null;
  const activeRowTotal = activeRow ? computeRow(activeRow, vatRate).total : 0;

  const completeRows = rows.filter(isRowComplete);
  const computedRows = completeRows.map((r) => computeRow(r, vatRate));
  const totalInvoices = completeRows.length;
  const grossSales = computedRows.reduce((s, c) => s + c.gross, 0);
  const taxableSales = roundMoney(computedRows.reduce((s, c) => s + c.taxable, 0));
  const totalVat = roundMoney(computedRows.reduce((s, c) => s + c.vat, 0));
  const grandTotal = roundMoney(computedRows.reduce((s, c) => s + c.total, 0));
  const totalPaid = completeRows.reduce((s, r) => s + paymentTotal(r), 0);
  const totalOutstanding = Math.max(grandTotal - totalPaid, 0);
  // What was received, by payment mode (a line with no mode takes the mode its account is linked to).
  const modeName = (p: PaymentLine) => modes.find((m) => m.id === p.modeId)?.name ?? modes.find((m) => m.accounts.some((a) => a.id === p.accountId))?.name ?? "Other";
  const paidByMode = Array.from(
    completeRows.flatMap((r) => r.payments).reduce((acc, p) => acc.set(modeName(p), (acc.get(modeName(p)) ?? 0) + p.amount), new Map<string, number>())
  ).filter(([, amount]) => amount > 0);

  return (
    <div className="space-y-4">
      <DraftBanner draft={draft} what="invoices" summary={draft.pending ? `${(draft.pending.value as Row[]).filter(isRowTouched).length} row${(draft.pending.value as Row[]).filter(isRowTouched).length === 1 ? "" : "s"}` : undefined} onRestore={restoreDraft} />
      <section className="rounded-lg border border-gray-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-semibold text-gray-900">Sales Entries</h2>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-center text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
              <tr>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Invoice No.</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Date</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Customer</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Bill Type</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Revenue</th>
                {projectChoices && projectChoices.length > 0 && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Project</th>}
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Gross Amount</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Taxable</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">VAT</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Total</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Payment</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => {
                const c = computeRow(row, vatRate);
                const showPreviewNumber = Boolean(row.invoiceDate || row.customerId);
                const previewNumber = showPreviewNumber
                  ? buildInvoiceNumber(
                      invoiceNumbering.prefix,
                      invoiceNumbering.suffix,
                      invoiceNumbering.nextSequence + i,
                      invoiceNumbering.format
                    )
                  : "";
                return (
                  <tr
                    key={i}
                    className="border-b border-line transition-colors hover:bg-hover"
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({ rowIndex: i, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <td className="px-1 py-1 text-center text-gray-500 text-sm whitespace-nowrap">{previewNumber}</td>
                    <td className="px-1 py-1 text-center">
                      <DatePicker id={`mi-date${i}`} max={today()} value={row.invoiceDate} onChange={(v) => updateRow(i, "invoiceDate", v)} className={`w-32 ${cellInputCls}`} />
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className="flex justify-center" data-field={`cust${i}`} data-opens>
                        <CustomerSelect
                          value={row.customerId}
                          options={customers}
                          onChange={(id) => updateRow(i, "customerId", id)}
                          onAdded={addCustomer}
                          className={`w-40 ${cellInputCls}`}
                        />
                      </div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <select
                        value={row.billType}
                        onChange={(e) => updateRowBillType(i, e.target.value as SalesBillType)}
                        className={`mx-auto block w-28 ${cellInputCls}`}
                      >
                        <option value="taxable">Taxable</option>
                        <option value="zero_rated">Zero-rated</option>
                      </select>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <RevenueAccountSelect
                        value={row.revenueAccountId}
                        onChange={(id) => setRows((prev) => prev.map((x, idx) => (idx === i ? { ...x, revenueAccountId: id } : x)))}
                        className={`mx-auto block w-40 ${cellInputCls}`}
                        blankLabel="Sales Revenue"
                      />
                    </td>
                    {projectChoices && projectChoices.length > 0 && (
                      <td className="px-1 py-1 text-center">
                        <select aria-label={`Row ${i + 1} project`} value={row.projectId ?? ""} onChange={(e) => setRows((prev) => prev.map((x, idx) => (idx === i ? { ...x, projectId: e.target.value } : x)))} className={`mx-auto block w-36 ${cellInputCls}`}>
                          <option value="">No project</option>
                          {projectChoices.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </td>
                    )}
                    <td className="px-1 py-1 text-center">
                      <AmountInput bare
                        data-field={`gross${i}`}
                        type="number"
                        step="0.01"
                        min="0"
                        value={row.grossAmount}
                        onChange={(e) => updateRow(i, "grossAmount", e.target.value)}
                        className={`w-24 text-center ${cellInputCls}`}
                      />
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className={`mx-auto w-24 ${calculatedCellCls}`}>{fmt(c.taxable)}</div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className={`mx-auto w-24 ${calculatedCellCls}`}>{fmt(c.vat)}</div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className="mx-auto w-24 rounded bg-gray-50 px-1.5 py-1 text-sm text-center font-medium text-gray-900">
                        {fmt(c.total)}
                      </div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <button
                        type="button"
                        onClick={() => handleRecordPayClick(i)}
                        className="whitespace-nowrap rounded border border-gray-300 text-gray-700 hover:bg-gray-50 text-xs px-2.5 py-1"
                      >
                        {row.payments.length > 0 ? "Edit Payment" : "Record Payment"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="mt-2 flex items-center gap-2">
          <span className="text-sm text-gray-500">Rows:</span>
          <AmountInput bare
            type="number"
            min="1"
            max="100"
            value={addCount}
            onChange={(e) => setAddCount(e.target.value)}
            className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-16"
          />
          <button type="button" onClick={handleAddRows} className="text-sm text-gray-600 hover:text-gray-900">
            + Add Rows
          </button>
        </div>
      </section>

      <div className="flex flex-wrap gap-4">
        <section className="w-72 rounded-lg border border-gray-200 bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold text-gray-900">Sales Summary</h2>
          <div className="space-y-1 text-sm text-gray-900">
            <div className="flex items-center justify-between">
              <span className="text-gray-500">Total Invoices</span>
              <span>{totalInvoices}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-gray-500">Gross Sales</span>
              <span>{fmt(grossSales)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-gray-500">Taxable Sales</span>
              <span>{fmt(taxableSales)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-gray-500">VAT</span>
              <span>{fmt(totalVat)}</span>
            </div>
            <div className="flex items-center justify-between border-t border-gray-200 pt-1.5 mt-1.5">
              <span className="font-semibold text-gray-900">Grand Total</span>
              <span className="text-base font-bold text-gray-900">{fmt(grandTotal)}</span>
            </div>
          </div>
        </section>

        <section className="w-72 rounded-lg border border-gray-200 bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold text-gray-900">Settlement Summary</h2>
          <div className="space-y-1 text-sm text-gray-900">
            {paidByMode.map(([name, amount]) => (
              <div key={name} className="flex items-center justify-between">
                <span className="text-gray-500">{name}</span>
                <span>{fmt(amount)}</span>
              </div>
            ))}
            <div className="flex items-center justify-between border-t border-gray-200 pt-1.5 mt-1.5">
              <span className="text-gray-500">Total paid</span>
              <span>{fmt(totalPaid)}</span>
            </div>
            <div className="flex items-center justify-between border-t border-gray-200 pt-1.5 mt-1.5">
              <span className="font-semibold text-gray-900">Outstanding</span>
              <span className="text-base font-bold text-gray-900">{fmt(totalOutstanding)}</span>
            </div>
          </div>
        </section>
      </div>

      <div className="flex items-center justify-end gap-3">
        <button
          type="button"
          onClick={performSave}
          disabled={saving}
          className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save"}
        </button>
        <button
          type="button"
          onClick={() => setConfirmReset(true)}
          disabled={saving}
          className="rounded text-gray-500 hover:text-gray-700 text-sm px-2 py-1.5 disabled:opacity-50"
        >
          Reset
        </button>
      </div>

      {savedInfo && (
        <SavedDialog
          title="Invoices saved"
          lines={[
            `${savedInfo.count} invoice${savedInfo.count === 1 ? "" : "s"} saved.`,
            `Total ${fmt(savedInfo.total)}, received ${fmt(savedInfo.paid)}.`,
          ]}
          onClose={() => setSavedInfo(null)}
        />
      )}

      {confirmReset && (
        <ConfirmDialog
          message="This will clear all entered rows. Continue?"
          onYes={performReset}
          onNo={() => setConfirmReset(false)}
        />
      )}

      {contextMenu && (
        <div
          className="fixed z-50 rounded border border-gray-200 bg-white py-1 shadow-lg"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          <button
            type="button"
            onClick={() => handleDeleteRow(contextMenu.rowIndex)}
            className="block w-full whitespace-nowrap px-4 py-1.5 text-left text-sm text-red-600 hover:bg-gray-50"
          >
            Delete this row
          </button>
        </div>
      )}

      {paymentRow !== null && activeRow && (
        <PaymentModal
          grandTotal={activeRowTotal}
          cashBankAccounts={cashBankAccounts}
          allCustomers={customers}
          customerBalances={customerBalances}
          initialCustomerId={activeRow.customerId}
          initialLines={activeRow.payments}
          saving={false}
          onCancel={() => setPaymentRow(null)}
          onConfirm={handleConfirmPayment}
        />
      )}

      {dialog}
    </div>
  );
}
