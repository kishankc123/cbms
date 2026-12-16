"use client";

import { useConfirmYear } from "@/components/fiscal-years-provider";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { okToChange } from "../suppliers/reconcile/confirm-change";
import { useWithAdded } from "@/components/quick-add/use-with-added";
import { SupplierSelect } from "@/components/quick-add/pickers";
import { ProjectSelect, useProjectChoices } from "@/components/project-select";
import { BillAvailableToggle } from "@/components/bill-available-toggle";
import { useProblem } from "@/components/problem-dialog";
import { checkProjectBudget } from "@/app/(app)/projects/actions";
import { createCashPurchase, updateCashPurchase, updateReconciledPurchaseBill, type CashBillType } from "./actions";
import { SavedScreen } from "@/components/saved-screen";
import { Amount } from "@/components/ui/data-table";
import { D } from "@/components/calendar/date-text";
import { RecordPayModal } from "./record-pay-modal";

import { DatePicker } from "@/components/calendar/date-picker";
import { todayIso } from "@/lib/calendar";
import { AmountInput } from "@/components/ui/amount-input";
import { namedStockItem } from "@/lib/inventory/names-stock-item";
import { LINE_TREATMENTS, lineVatRate, splitByTreatment, type LineTreatment } from "@/lib/purchases/vat-lines";
type Vendor = { id: string; name: string };
type Account = { id: string; code: string; name: string };
type CashBankGroup = { id: string; code: string; name: string; children: { id: string; code: string; name: string }[] };
type PaymentLine = { accountId: string; amount: number; modeId?: string | null };

type LineRow = {
  description: string;
  categoryId: string;
  rate: string;
  quantity: string;
  discount: string;
  /** On a VAT bill: whether the line carries VAT. */
  taxTreatment: LineTreatment;
  /** A project of this line's own; blank, the line follows the bill's. */
  projectId?: string;
};

export const BILL_TYPE_OPTIONS: { value: CashBillType; label: string }[] = [
  { value: "no_bill", label: "No bill" },
  { value: "vat", label: "VAT" },
  { value: "pan", label: "PAN" },
  { value: "estimate", label: "Estimate" },
  { value: "challan", label: "Challan" },
];

const MIN_LINES = 4;
const fmt = (n: number) => n.toFixed(2);
const today = () => todayIso();
const emptyLine = (): LineRow => ({ description: "", categoryId: "", rate: "", quantity: "", discount: "0", taxTreatment: "taxable", projectId: "" });
const cell = (row: number, col: string) => `[data-row="${row}"][data-col="${col}"]`;

// VAT only applies when the bill type is VAT — any other bill type books the taxable amount with no VAT.
function computeLine(line: LineRow, vatRate: number) {
  const rate = parseFloat(line.rate) || 0;
  const quantity = parseFloat(line.quantity) || 0;
  const discount = parseFloat(line.discount) || 0;
  const gross = rate * quantity;
  const taxable = Math.max(gross - discount, 0);
  const vat = taxable * (lineVatRate("vat", line.taxTreatment, vatRate) / 100);
  const total = taxable + vat;
  return { gross, taxable, vat, total };
}

const hasAmounts = (line: LineRow) => (parseFloat(line.rate) || 0) > 0 && (parseFloat(line.quantity) || 0) > 0;
const isLineComplete = (line: LineRow) => Boolean(line.categoryId && hasAmounts(line));
const isLineTouched = (line: LineRow) => Boolean(line.description.trim() || line.categoryId || line.rate || (parseFloat(line.quantity) || 0) > 0);

export type InitialConsumableBill = {
  billId: string;
  billNumber: string;
  billDate: string;
  vendorId: string;
  billType: CashBillType;
  billAvailable?: boolean | null;
  lines: { description: string; categoryId: string; rate: number; quantity: number; discount: number; taxTreatment?: LineTreatment; projectId?: string | null }[];
  payments: PaymentLine[];
  projectId?: string | null;
  /** A line of it was matched to a bank statement or ticked in a cash reconciliation: its date, lines and payments are locked. */
  reconciled?: boolean;
};

const inputCls =
  "w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]";
const inputErrCls = "w-full rounded border border-red-400 bg-white px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red-400";
const cellInputCls =
  "rounded border border-gray-300 bg-white px-1.5 py-1 text-sm text-center focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]";
const calculatedCellCls = "rounded bg-gray-50 px-1.5 py-1 text-sm text-center text-gray-600";

// Same shape as the Stockable purchase invoice form (header, lines, summary, Record Pay + Save) for one
// consumable bill: no item picker, the line's description is typed instead, and each line is booked to a
// purchase category. Nothing is assumed paid: record whatever was paid (all, some or none); any balance is owed to
// the supplier, who can be chosen here or in Record Pay.
export function ConsumablePurchaseForm({
  vendors: vendorsProp,
  categoryAccounts,
  cashBankAccounts,
  vendorBalances,
  vatRate,
  stockItemNames = [],
  initial,
  onDone,
  onFinished,
  onDirtyChange,
}: {
  vendors: Vendor[];
  categoryAccounts: Account[];
  cashBankAccounts: CashBankGroup[];
  vendorBalances: Record<string, number>;
  vatRate: number;
  /** Items whose stock is kept: a line naming one gets a note (it never blocks). */
  stockItemNames?: string[];
  initial?: InitialConsumableBill;
  onDone?: () => void;
  /** A new bill was saved and the person is finished entering: go back to the list. */
  onFinished?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const router = useRouter();
  const [vendors, addVendor] = useWithAdded(vendorsProp);
  const [billDate, setBillDate] = useState(initial?.billDate ?? today());
  const [billNumber, setBillNumber] = useState(initial?.billNumber ?? "");
  const [vendorId, setVendorId] = useState(initial?.vendorId ?? "");
  const [projectId, setProjectId] = useState(initial?.projectId ?? "");
  // Each line may go to a project of its own; the column appears only when the organization uses projects.
  const projectChoices = useProjectChoices([initial?.projectId ?? "", ...(initial?.lines ?? []).map((l) => l.projectId ?? "")].filter(Boolean));
  const showLineProjects = Boolean(projectChoices && projectChoices.length > 0);
  const [billType, setBillType] = useState<CashBillType>(initial?.billType ?? "no_bill");
  const [billAvailable, setBillAvailable] = useState(initial?.billAvailable ?? true);
  // Reconciled: the date, bill type, lines and payments are locked; the supplier, bill number and bill in hand can still change, with a reason when the supplier changes.
  const lockedRecon = Boolean(initial?.reconciled);
  const [changeReason, setChangeReason] = useState("");
  const [lines, setLines] = useState<LineRow[]>(() =>
    initial && initial.lines.length > 0
      ? initial.lines.map((l) => ({ description: l.description, categoryId: l.categoryId, rate: String(l.rate), quantity: String(l.quantity), discount: String(l.discount), taxTreatment: l.taxTreatment ?? "taxable", projectId: l.projectId ?? "" }))
      : Array.from({ length: MIN_LINES }, emptyLine)
  );
  const [payments, setPayments] = useState<PaymentLine[]>(initial?.payments ?? []);
  const [showPayment, setShowPayment] = useState(false);
  const confirmYear = useConfirmYear();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ number: string; date: string; supplier: string; total: number; paid: number; payment: { accountId: string; modeId: string | null } | null } | null>(null);
  // How the last bill was paid: offered again the next time Record Pay is opened, for a run of bills paid the same way.
  const [carryPay, setCarryPay] = useState<{ accountId: string; modeId: string | null } | null>(null);
  const [badFields, setBadFields] = useState<Set<string>>(new Set());
  // Problems are shown in a dialog that says why; closing it puts the cursor in the field that needs attention.
  const { report, dialog } = useProblem();
  const ask = useConfirm();

  useEffect(() => {
    if (!showPayment) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setShowPayment(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showPayment]);

  useEffect(() => {
    if (!onDirtyChange) return;
    onDirtyChange(Boolean(billNumber.trim() || vendorId || payments.length > 0 || lines.some(isLineTouched) || (initial && billDate !== initial.billDate)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billNumber, vendorId, payments, lines]);

  function updateLine(i: number, field: keyof LineRow, value: string) {
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, [field]: value } : l)));
  }
  const handleAddLine = () => setLines((prev) => [...prev, emptyLine()]);
  const handleDeleteLine = (i: number) => setLines((prev) => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : prev));

  const effectiveVatRate = billType === "vat" ? vatRate : 0;
  const computedLines = lines.map((l) => computeLine(l, effectiveVatRate));
  const grandGross = computedLines.reduce((s, c) => s + c.gross, 0);
  const showTreatment = billType === "vat";
  const split = splitByTreatment(billType, computedLines.map((c, i) => ({ taxable: c.taxable, taxTreatment: lines[i].taxTreatment })));
  const grandVat = computedLines.reduce((s, c) => s + c.vat, 0);
  const grandTotal = computedLines.reduce((s, c) => s + c.total, 0);
  const grandDiscount = lines.reduce((s, l) => s + (parseFloat(l.discount) || 0), 0);
  // New bills have no discount; the column appears only on an older bill that already carries one.
  const showDiscount = Boolean(initial?.lines.some((l) => l.discount > 0));
  const paidTotal = payments.reduce((s, p) => s + p.amount, 0);
  const remaining = Math.max(grandTotal - paidTotal, 0);
  const paymentStatus = paidTotal <= 0 ? "Unpaid" : remaining <= 0.005 ? "Paid" : "Partially paid";

  const bad = (k: string) => badFields.has(k);

  async function performSave() {
    // The first thing that needs attention, in the order it appears on the page.
    let problem: { message: string; target: string; field: string } | null = null;
    const incomplete = lines.findIndex((l) => isLineTouched(l) && !isLineComplete(l));
    if (!billDate) problem = { message: "Please enter the bill date.", target: "#cp-date", field: "date" };
    else if (incomplete >= 0) {
      const l = lines[incomplete];
      if (!l.categoryId) problem = { message: `Line ${incomplete + 1}: select a category. Finish or clear the line before saving.`, target: cell(incomplete, "category"), field: `cat${incomplete}` };
      else if (!(parseFloat(l.rate) > 0)) problem = { message: `Line ${incomplete + 1}: enter the rate. Finish or clear the line before saving.`, target: cell(incomplete, "rate"), field: `rate${incomplete}` };
      else problem = { message: `Line ${incomplete + 1}: enter the quantity. Finish or clear the line before saving.`, target: cell(incomplete, "qty"), field: `qty${incomplete}` };
    } else if (!lines.some(isLineComplete)) problem = { message: "Add at least one line with a category, rate and quantity.", target: cell(0, "category"), field: "cat0" };
    else if (paidTotal - grandTotal > 0.004) {
      problem = { message: `The recorded payments (${fmt(paidTotal)}) can't be more than the bill total (${fmt(grandTotal)}). Edit the payment.`, target: '[data-field="pay"]', field: "" };
    } else if (grandTotal - paidTotal > 0.004 && !vendorId) {
      problem = { message: `Select a supplier — the unpaid balance of ${fmt(grandTotal - paidTotal)} is owed to them.`, target: '[data-field="supplier"]', field: "" };
    }
    setBadFields(problem?.field ? new Set([problem.field]) : new Set());
    if (problem) return report(problem.message, problem.target);

    if (initial && !(await okToChange(ask, "bill", initial.billId))) return;
    // A cost that would take a project past its budget is asked about first (it never blocks).
    if (!lockedRecon) {
      const items = lines.filter(isLineComplete).flatMap((l, i) => {
        const project = l.projectId || projectId;
        const amount = Math.max((parseFloat(l.rate) || 0) * (parseFloat(l.quantity) || 0) - (parseFloat(l.discount) || 0), 0);
        return project && l.categoryId ? [{ projectId: project, accountId: l.categoryId, amount: Math.round(amount * 100) / 100, key: i }] : [];
      });
      const warnings = items.length > 0 ? await checkProjectBudget({ items: items.map(({ key: _k, ...rest }) => (void _k, rest)), excludeSourceId: initial?.billId ?? null }).catch(() => []) : [];
      if (warnings.length > 0 && !(await ask(`${warnings.join(" ")} Save anyway?`, { confirmLabel: "Save anyway" }))) return;
    }
    if (!lockedRecon && !(await confirmYear(billDate))) return;
    setSaving(true);
    try {
      const payload = {
        billNumber: billNumber.trim(),
        billDate,
        vendorId,
        billType,
        billAvailable,
        lines: lines.filter(isLineComplete).map((l) => ({
          description: l.description.trim(),
          categoryId: l.categoryId,
          rate: parseFloat(l.rate) || 0,
          quantity: parseFloat(l.quantity) || 0,
          discount: parseFloat(l.discount) || 0,
          ...(billType === "vat" && l.taxTreatment !== "taxable" ? { taxTreatment: l.taxTreatment } : {}),
          ...(l.projectId ? { projectId: l.projectId } : {}),
        })),
        payments,
        projectId: projectId || null,
      };
      let savedNumber = "";
      if (initial && lockedRecon) await updateReconciledPurchaseBill({ billId: initial.billId, vendorId, billNumber: billNumber.trim(), billAvailable, reason: changeReason.trim() });
      else if (initial) await updateCashPurchase({ ...payload, billId: initial.billId });
      else savedNumber = (await createCashPurchase(payload)).billNumber;

      if (onDone) {
        onDone();
      } else {
        setSaved({
          number: savedNumber,
          date: billDate,
          supplier: vendors.find((v) => v.id === vendorId)?.name ?? "",
          total: grandTotal,
          paid: paidTotal,
          payment: payments[0] ? { accountId: payments[0].accountId, modeId: payments[0].modeId ?? null } : null,
        });
      }
      onDirtyChange?.(false);
      router.refresh();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Failed to save";
      const rules: [RegExp, string][] = [
        [/closed period|bill date/i, "#cp-date"],
        [/already recorded|bill number/i, '[data-field="billNumber"]'],
        [/category/i, cell(0, "category")],
        [/supplier/i, '[data-field="supplier"]'],
        [/payment|Cash or Bank/i, '[data-field="pay"]'],
        [/line/i, cell(0, "rate")],
      ];
      report(message, rules.find(([re]) => re.test(message))?.[1] ?? null);
    } finally {
      setSaving(false);
    }
  }

  // Starts the next bill: blank, or (same date) with the date, bill type and way of paying kept.
  function startAnother(sameDate: boolean) {
    setBillDate(sameDate && saved ? saved.date : today());
    setBillNumber("");
    setVendorId("");
    if (!sameDate) setBillType("no_bill");
    setBillAvailable(true);
    setLines(Array.from({ length: MIN_LINES }, emptyLine));
    setPayments([]);
    setCarryPay(sameDate ? saved?.payment ?? null : null);
    setSaved(null);
  }

  return (
    <div className="space-y-4">
      {lockedRecon && (
        <p className="rounded-md border border-[var(--warning-border)] bg-[var(--warning-bg)] px-3 py-2 text-xs text-[var(--warning-text)]">
          This bill has been reconciled, so its date, lines, VAT, totals and payments are locked. You can still change the supplier, bill number and whether the bill is in hand. Moving it to another supplier is recorded with your reason.
        </p>
      )}
      <section className="rounded-lg border border-gray-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-semibold text-gray-900">Purchase Details</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Date</label>
            <DatePicker
              id="cp-date"
              disabled={lockedRecon}
              max={today()}
              value={billDate}
              onChange={(v) => {
                setBillDate(v);
                setBadFields((p) => new Set([...p].filter((k) => k !== "date")));
              }}
              className={bad("date") ? inputErrCls : inputCls}
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Bill Number (optional)</label>
            <input data-field="billNumber" value={billNumber} onChange={(e) => setBillNumber(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Supplier (required unless paid in full)</label>
            <div data-field="supplier" data-opens>
              <SupplierSelect value={vendorId} options={vendors} onChange={setVendorId} onAdded={addVendor} className={inputCls} />
            </div>
          </div>
          <ProjectSelect value={projectId} onChange={setProjectId} disabled={lockedRecon} hint={lockedRecon ? "The project can't be changed once the bill has been reconciled." : undefined} />
          <div>
            <label className="block text-xs text-gray-500 mb-1">Bill Type</label>
            <select value={billType} onChange={(e) => setBillType(e.target.value as CashBillType)} disabled={lockedRecon} className={inputCls}>
              {BILL_TYPE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="mt-3">
          <BillAvailableToggle value={billAvailable} onChange={setBillAvailable} />
        </div>
        {lockedRecon && (
          <div className="mt-3">
            <label className="block text-xs text-gray-500 mb-1">Reason for the change</label>
            <input value={changeReason} onChange={(e) => setChangeReason(e.target.value)} placeholder="Needed if you change the supplier" className={inputCls} />
          </div>
        )}
      </section>

      <section className="rounded-lg border border-gray-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-semibold text-gray-900">Purchase Items</h2>
        <fieldset disabled={lockedRecon} className="min-w-0 border-0 p-0">

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-center text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
              <tr>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Description</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Category</th>
                {showLineProjects && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Project</th>}
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Rate</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Qty</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Gross</th>
                {showDiscount && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Discount</th>}
                {showTreatment && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">VAT</th>}
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Amount</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">VAT amount</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Total</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap"></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, i) => {
                const c = computedLines[i];
                const stockItem = lockedRecon ? null : namedStockItem(line.description, stockItemNames);
                return (
                  <tr key={i} className="border-b border-line transition-colors hover:bg-hover">
                    <td className="px-1 py-1 text-center">
                      <input
                        value={line.description}
                        onChange={(e) => updateLine(i, "description", e.target.value)}
                        placeholder="Details"
                        className={`w-[206px] ${cellInputCls}`}
                      />
                      {stockItem && (
                        <p role="status" className="mx-auto mt-1 w-[206px] text-left text-xs text-[var(--warning-text)]">
                          {stockItem} is a stock item. Saved here, it is a cost at once and is not added to stock. To add it to stock, use Stockable purchase.
                        </p>
                      )}
                    </td>
                    <td className="px-1 py-1 text-center">
                      <select
                        data-row={i}
                        data-col="category"
                        value={line.categoryId}
                        onChange={(e) => {
                          updateLine(i, "categoryId", e.target.value);
                          setBadFields((p) => new Set([...p].filter((k) => k !== `cat${i}`)));
                        }}
                        className={`w-[190px] ${cellInputCls} ${bad(`cat${i}`) ? "border-red-400" : ""}`}
                      >
                        <option value="">Select category</option>
                        {categoryAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.code} — {a.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    {showLineProjects && (
                      <td className="px-1 py-1 text-center">
                        <select aria-label={`Line ${i + 1} project`} value={line.projectId ?? ""} disabled={lockedRecon} onChange={(e) => updateLine(i, "projectId", e.target.value)} className={`w-[150px] ${cellInputCls}`}>
                          <option value="">Same as bill</option>
                          {projectChoices?.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </td>
                    )}
                    <td className="px-1 py-1 text-center">
                      <AmountInput bare
                        type="number"
                        step="0.01"
                        min="0"
                        data-row={i}
                        data-col="rate"
                        value={line.rate}
                        onChange={(e) => updateLine(i, "rate", e.target.value)}
                        className={`w-[95px] ${cellInputCls} ${bad(`rate${i}`) ? "border-red-400" : ""}`}
                      />
                    </td>
                    <td className="px-1 py-1 text-center">
                      <AmountInput bare
                        type="number"
                        step="0.01"
                        min="0"
                        data-row={i}
                        data-col="qty"
                        value={line.quantity}
                        onChange={(e) => updateLine(i, "quantity", e.target.value)}
                        className={`w-[79px] ${cellInputCls} ${bad(`qty${i}`) ? "border-red-400" : ""}`}
                      />
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className={`mx-auto w-[95px] ${calculatedCellCls}`}>{fmt(c.gross)}</div>
                    </td>
                    {showDiscount && (
                      <td className="px-1 py-1 text-center">
                        <AmountInput bare
                          type="number"
                          step="0.01"
                          min="0"
                          value={line.discount}
                          onChange={(e) => updateLine(i, "discount", e.target.value)}
                          className={`w-[95px] ${cellInputCls}`}
                        />
                      </td>
                    )}
                    {showTreatment && (
                      <td className="px-1 py-1 text-center">
                        <select value={line.taxTreatment} onChange={(e) => updateLine(i, "taxTreatment", e.target.value)} className={`w-28 ${cellInputCls}`} aria-label="VAT treatment of this line">
                          {LINE_TREATMENTS.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.value === "taxable" ? `Taxable ${vatRate}%` : t.label}
                            </option>
                          ))}
                        </select>
                      </td>
                    )}
                    <td className="px-1 py-1 text-center">
                      <div className={`mx-auto w-[95px] ${calculatedCellCls}`}>{fmt(c.taxable)}</div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className={`mx-auto w-[95px] ${calculatedCellCls}`}>{fmt(c.vat)}</div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className="mx-auto w-[95px] rounded bg-gray-50 px-1.5 py-1 text-sm text-center font-medium text-gray-900">{fmt(c.total)}</div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <button type="button" onClick={() => handleDeleteLine(i)} className="text-xs text-gray-400 hover:text-red-600">
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <button type="button" onClick={handleAddLine} className="mt-2 text-sm text-gray-600 hover:text-gray-900">
          + Add Line
        </button>
        </fieldset>
      </section>

      <div className="flex flex-wrap gap-4">
        <section className="w-72 rounded-lg border border-gray-200 bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold text-gray-900">Purchase Summary</h2>
          <div className="space-y-1 text-sm text-gray-900">
            <div className="flex items-center justify-between">
              <span className="text-gray-500">Gross</span>
              <span>{fmt(grandGross)}</span>
            </div>
            {showDiscount && (
              <div className="flex items-center justify-between">
                <span className="text-gray-500">Discount</span>
                <span>{fmt(grandDiscount)}</span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-gray-500">{billType === "vat" ? "Taxable amount" : "Amount"}</span>
              <span>{fmt(split.taxable)}</span>
            </div>
            {split.zeroRated > 0 && (
              <div className="flex items-center justify-between">
                <span className="text-gray-500">Zero-rated</span>
                <span>{fmt(split.zeroRated)}</span>
              </div>
            )}
            {split.exempt > 0 && (
              <div className="flex items-center justify-between">
                <span className="text-gray-500">Exempt</span>
                <span>{fmt(split.exempt)}</span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-gray-500">VAT</span>
              <span>{fmt(grandVat)}</span>
            </div>
            <div className="flex items-center justify-between border-t border-gray-200 pt-1.5 mt-1.5">
              <span className="font-semibold text-gray-900">Total</span>
              <span className="text-base font-bold text-gray-900">{fmt(grandTotal)}</span>
            </div>
          </div>
        </section>

        <section className="w-72 rounded-lg border border-gray-200 bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold text-gray-900">Settlement</h2>
          <div className="space-y-1 text-sm text-gray-900">
            <div className="flex items-center justify-between">
              <span className="text-gray-500">Payment Status</span>
              <span className={paymentStatus === "Paid" ? "font-medium text-green-700" : paymentStatus === "Partially paid" ? "font-medium text-amber-700" : "font-medium text-gray-500"}>{paymentStatus}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-gray-500">Paid Amount</span>
              <span>{fmt(paidTotal)}</span>
            </div>
            <div className="flex items-center justify-between border-t border-gray-200 pt-1.5 mt-1.5">
              <span className="font-semibold text-gray-900">Outstanding</span>
              <span className="text-base font-bold text-gray-900">{fmt(remaining)}</span>
            </div>
          </div>
        </section>
      </div>

      <div className="flex items-center justify-end gap-3">
        <button
          type="button"
          data-field="pay"
          disabled={lockedRecon}
          onClick={() => setShowPayment(true)}
          className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-line-strong bg-surface px-3 py-[5px] text-[13px] font-medium text-ink transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-50 whitespace-nowrap"
        >
          {payments.length > 0 ? "Edit Pay" : "Record Pay"}
        </button>
        <button
          type="button"
          onClick={performSave}
          disabled={saving}
          className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save"}
        </button>
        {onDone && (
          <button type="button" onClick={onDone} disabled={saving} className="rounded text-gray-500 hover:text-gray-700 text-sm px-2 py-1.5 disabled:opacity-50">
            Cancel
          </button>
        )}
      </div>

      {dialog}

      {saved && (
        <SavedScreen
          title="Purchase saved"
          number={saved.number}
          rows={[
            { label: "Date", value: <D value={saved.date} /> },
            ...(saved.supplier ? [{ label: "Supplier", value: saved.supplier }] : []),
            { label: "Bill total", value: <Amount value={saved.total} /> },
            { label: saved.paid > 0 && saved.paid < saved.total ? "Paid so far" : "Paid", value: saved.paid > 0 ? <Amount value={saved.paid} /> : "Not yet: owed" },
          ]}
          onDone={() => {
            startAnother(false);
            onFinished?.();
          }}
          onAnother={() => startAnother(false)}
          onSameDate={() => startAnother(true)}
        />
      )}

      {showPayment && (
        <RecordPayModal
          total={grandTotal}
          cashBankAccounts={cashBankAccounts}
          allVendors={vendors}
          vendorBalances={vendorBalances}
          initialVendorId={vendorId}
          initialLines={payments.length > 0 || !carryPay ? payments : [{ accountId: carryPay.accountId, modeId: carryPay.modeId, amount: grandTotal }]}
          saving={false}
          onCancel={() => setShowPayment(false)}
          onConfirm={(p, chosenVendorId) => {
            setPayments(p);
            if (chosenVendorId) setVendorId(chosenVendorId);
            setShowPayment(false);
          }}
        />
      )}
    </div>
  );
}
