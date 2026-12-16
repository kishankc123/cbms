"use client";

import { useConfirmYear } from "@/components/fiscal-years-provider";
import { useEffect, useMemo, useState } from "react";
import { useOpeningDateGuard } from "@/components/inventory/opening-date";
import { useRouter } from "next/navigation";
import { useWithAdded } from "@/components/quick-add/use-with-added";
import { CustomerSelect, ItemSelect } from "@/components/quick-add/pickers";
import { LineDescription } from "@/components/line-description";
import { useProblem, type FieldRules } from "@/components/problem-dialog";
import { createSingleInvoice, updateSingleInvoice, updateReconciledSalesInvoice, type SalesBillType } from "./actions";
import { PaymentModal } from "./payment-modal";
import { roundMoney, salesLineAmounts } from "@/lib/sales/line-amounts";
import { SavedScreen } from "@/components/saved-screen";
import { Amount } from "@/components/ui/data-table";
import { D } from "@/components/calendar/date-text";
import { useSalesView } from "./sales-view-tabs";
import { DraftBanner, useDraft } from "@/components/use-draft";
import { RevenueAccountSelect } from "@/components/revenue-account-select";
import { ProjectSelect, useProjectChoices } from "@/components/project-select";

import { DatePicker } from "@/components/calendar/date-picker";
import { todayIso } from "@/lib/calendar";
import { AmountInput } from "@/components/ui/amount-input";
type Customer = { id: string; name: string };
type Item = { id: string; name: string; sellingPrice: string };
type CashBankGroup = { id: string; code: string; name: string; children: { id: string; code: string; name: string }[] };
type PaymentLine = { accountId: string; amount: number; modeId?: string | null };

type LineRow = {
  itemId: string;
  description: string;
  rate: string;
  quantity: string;
  discount: string;
  /** A project of this line's own; blank, the line follows the invoice's. */
  projectId?: string;
};

const MIN_LINES = 4;
const fmt = (n: number) => n.toFixed(2);
const today = () => todayIso();
const emptyLine = (): LineRow => ({ itemId: "", description: "", rate: "", quantity: "", discount: "0", projectId: "" });

function computeLine(line: LineRow, vatRate: number) {
  const rate = parseFloat(line.rate) || 0;
  const quantity = parseFloat(line.quantity) || 0;
  const discount = parseFloat(line.discount) || 0;
  return salesLineAmounts(rate * quantity, discount, vatRate);
}

function isLineComplete(line: LineRow) {
  return Boolean((parseFloat(line.rate) || 0) > 0 && (parseFloat(line.quantity) || 0) > 0);
}

function isLineTouched(line: LineRow) {
  return Boolean(line.itemId || line.description.trim() || line.rate || (parseFloat(line.quantity) || 0) > 0);
}

export type InitialSingleInvoice = {
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate?: string | null;
  customerId: string;
  billType: SalesBillType;
  revenueAccountId?: string | null;
  projectId?: string | null;
  lines: { itemId: string | null; description: string; rate: number; quantity: number; discount: number; projectId?: string | null }[];
  payments: PaymentLine[];
  /** A line of it was matched to a bank statement or ticked in a cash reconciliation: its date, items and payments are locked. */
  reconciled?: boolean;
};

type FieldErrors = { invoiceNumber?: string; date?: string; dueDate?: string; customerId?: string; items?: string };

// Which field a message from the server is about, so the cursor can be put there after the message is read.
const SERVER_RULES: FieldRules = [
  [/closed period|invoice date|inventory opening date/i, "#si-date"],
  [/invoice number/i, '[data-field="invoiceNumber"]'],
  [/customer/i, '[data-field="customer"]'],
  [/due date/i, "#si-due"],
  [/item|line|stock|rate|quantity/i, '[data-field="firstRate"]'],
  [/payment|cash or bank/i, '[data-field="pay"]'],
];

const inputCls =
  "w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]";
const inputErrCls =
  "w-full rounded border border-red-400 bg-white px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red-400";
const cellInputCls =
  "rounded border border-gray-300 bg-white px-1.5 py-1 text-sm text-center focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]";
const calculatedCellCls = "rounded bg-gray-50 px-1.5 py-1 text-sm text-center text-gray-600";

// Same shape as the Stockable purchase invoice form (header + item-line
// grid + Record Pay + Save), mirrored on the sales side — one customer
// invoice with multiple item lines, created (or, with `initial`, edited) in
// a single Save.
export function SingleInvoiceForm({
  customers: customersProp,
  items: itemsProp,
  trackCogs,
  cashBankAccounts,
  customerBalances,
  vatRate,
  initial,
  nextInvoiceNumber,
  draftKey,
  onDone,
  onDirtyChange,
}: {
  customers: Customer[];
  items: Item[];
  /** Whether new lines are picked as stock items. Off: they are typed. */
  trackCogs: boolean;
  cashBankAccounts: CashBankGroup[];
  customerBalances: Record<string, number>;
  vatRate: number;
  initial?: InitialSingleInvoice;
  nextInvoiceNumber?: string;
  /** Names this person's saved draft of a new invoice (not used when editing). */
  draftKey?: string;
  onDone?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const router = useRouter();
  // Options plus anything just created with "Add new" (the server list catches up after a refresh).
  const [customers, addCustomer] = useWithAdded(customersProp);
  const [items, addItem] = useWithAdded(itemsProp);
  // A saved invoice is edited the way it was saved: with items if any line names one, as typed text if its lines are typed.
  const typed = initial ? !initial.lines.some((l) => l.itemId) && (!trackCogs || initial.lines.some((l) => l.description.trim())) : !trackCogs;
  const [invoiceDate, setInvoiceDate] = useState(initial?.invoiceDate ?? today());
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? "");
  // Holds only a hand-typed override; while empty and untouched, the field displays (and submits)
  // nextInvoiceNumber directly, so a fresh value from router.refresh() after a save is picked up for free.
  const [invoiceNumberOverride, setInvoiceNumberOverride] = useState<string | null>(null);
  const invoiceNumber = initial ? (invoiceNumberOverride ?? initial.invoiceNumber) : (invoiceNumberOverride ?? nextInvoiceNumber ?? "");
  const [customerId, setCustomerId] = useState(initial?.customerId ?? "");
  const [billType, setBillType] = useState<SalesBillType>(initial?.billType ?? "taxable");
  const [revenueAccountId, setRevenueAccountId] = useState(initial?.revenueAccountId ?? "");
  const [projectId, setProjectId] = useState(initial?.projectId ?? "");
  // Reconciled: the date, bill type, items and payments are locked; the customer, revenue account, invoice number and due date can still change, with a reason when the books move.
  const lockedRecon = Boolean(initial?.reconciled);
  const [changeReason, setChangeReason] = useState("");
  const [lines, setLines] = useState<LineRow[]>(() =>
    initial && initial.lines.length > 0
      ? initial.lines.map((l) => ({
          itemId: l.itemId ?? "",
          description: l.description,
          rate: String(l.rate),
          quantity: String(l.quantity),
          discount: String(l.discount),
          projectId: l.projectId ?? "",
        }))
      : Array.from({ length: MIN_LINES }, emptyLine)
  );
  // Each line may go to a project of its own; the column appears only when the organization uses projects.
  const projectChoices = useProjectChoices([initial?.projectId ?? "", ...(initial?.lines ?? []).map((l) => l.projectId ?? "")].filter(Boolean));
  const showLineProjects = Boolean(projectChoices && projectChoices.length > 0);
  const [payments, setPayments] = useState<PaymentLine[]>(initial?.payments ?? []);
  const [showPayment, setShowPayment] = useState(false);
  const confirmYear = useConfirmYear();
  const [saving, setSaving] = useState(false);
  // Problems are shown in a dialog that says why; closing it puts the cursor in the field that needs attention.
  const { report, reportError, dialog } = useProblem();
  // Shown after every new invoice is saved, so it is clear it went in.
  const [saved, setSaved] = useState<{ number: string; date: string; customer: string; total: number; paid: number; payment: { accountId: string; modeId: string | null } | null } | null>(null);
  // How the last invoice was paid: offered again the next time Record Payment is opened, for a run of invoices paid the same way.
  const [carryPay, setCarryPay] = useState<{ accountId: string; modeId: string | null } | null>(null);
  const { showInvoices } = useSalesView();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  // What is typed is kept in this browser as it goes, and offered back after a reload or a lost connection. The invoice number is only
  // kept when it was typed by hand: an automatic number is never saved, so a restored draft always takes the next free number, never one
  // that has been used since (by this form, the Multi-Invoice tab or anyone else).
  const draftValue = useMemo(
    () => ({ invoiceDate, dueDate, customerId, billType, revenueAccountId, lines, payments, invoiceNumberOverride: invoiceNumberOverride && invoiceNumberOverride !== nextInvoiceNumber ? invoiceNumberOverride : null }),
    [invoiceDate, dueDate, customerId, billType, revenueAccountId, lines, payments, invoiceNumberOverride, nextInvoiceNumber]
  );
  const draft = useDraft<typeof draftValue>(!initial && draftKey ? "cbms-draft:sales-single:" + draftKey : null, draftValue, Boolean(customerId || payments.length > 0 || lines.some(isLineTouched) || invoiceNumberOverride));
  function restoreDraft() {
    const d = draft.restore();
    if (!d) return;
    setInvoiceDate(d.invoiceDate || today());
    setDueDate(d.dueDate);
    setCustomerId(d.customerId);
    setBillType(d.billType);
    setRevenueAccountId(d.revenueAccountId);
    setLines(d.lines.length > 0 ? d.lines : Array.from({ length: MIN_LINES }, emptyLine));
    setPayments(d.payments);
    setInvoiceNumberOverride(d.invoiceNumberOverride);
  }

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
    // The auto-filled invoice number alone shouldn't count as "touched" — only a hand-typed override does.
    const dirty = Boolean(
      invoiceNumberOverride ||
        customerId ||
        payments.length > 0 ||
        lines.some(isLineTouched) ||
        (initial && invoiceDate !== initial.invoiceDate)
    );
    onDirtyChange(dirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceNumberOverride, customerId, payments, lines]);

  function updateLine(i: number, field: keyof LineRow, value: string, known?: Item) {
    setLines((prev) =>
      prev.map((l, idx) => {
        if (idx !== i) return l;
        if (field === "itemId") {
          const item = known ?? items.find((it) => it.id === value);
          return {
            ...l,
            itemId: value,
            description: item ? item.name : l.description,
            rate: item ? item.sellingPrice : l.rate,
          };
        }
        return { ...l, [field]: value };
      })
    );
  }

  // A typed line that names a product takes its price, if no price is entered yet.
  function typeDescription(i: number, text: string, match: Item | undefined) {
    setLines((prev) => prev.map((l, idx) => (idx !== i ? l : { ...l, description: text, ...(match && !l.rate ? { rate: match.sellingPrice } : {}) })));
  }

  function handleAddLine() {
    setLines((prev) => [...prev, emptyLine()]);
  }

  function handleDeleteLine(i: number) {
    setLines((prev) => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : prev));
  }

  // Zero-rated bills never carry VAT, regardless of the tenant's registered rate.
  const effectiveVatRate = billType === "taxable" ? vatRate : 0;
  const computedLines = lines.map((l) => computeLine(l, effectiveVatRate));
  const grandGross = roundMoney(computedLines.reduce((s, c) => s + c.gross, 0));
  const grandTaxable = roundMoney(computedLines.reduce((s, c) => s + c.taxable, 0));
  const grandVat = roundMoney(computedLines.reduce((s, c) => s + c.vat, 0));
  // As the server adds it up: taxable and VAT, each summed from rounded lines.
  const grandTotal = roundMoney(grandTaxable + grandVat);
  const grandDiscount = lines.reduce((s, l) => s + (parseFloat(l.discount) || 0), 0);
  const paidTotal = payments.reduce((s, p) => s + p.amount, 0);
  const remaining = Math.max(grandTotal - paidTotal, 0);
  const paymentStatus = paidTotal <= 0 ? "Unpaid" : remaining <= 0.005 ? "Paid" : "Partially paid";

  // A document dated before the Inventory Opening Date can't move stock: say so at once, and ask what to do when saving.
  const { guard: guardOpeningDate, notice: openingDateNotice } = useOpeningDateGuard(invoiceDate, !typed && lines.some((l) => Boolean(l.itemId)));

  async function performSave() {
    if (!guardOpeningDate()) return;
    const errors: FieldErrors = {};
    if (!invoiceNumber.trim()) errors.invoiceNumber = "Invoice number is required.";
    if (!invoiceDate) errors.date = "Please enter the invoice date.";
    if (!customerId && !(grandTotal > 0 && remaining <= 0.005)) errors.customerId = "Choose a customer, or record the full payment to save it as a cash sale.";
    if (dueDate && dueDate < invoiceDate) errors.dueDate = "The due date can't be before the invoice date.";
    if (!lines.some(isLineComplete)) errors.items = "Add at least one line with a valid rate and quantity.";
    setFieldErrors(errors);
    // The first problem, in the order it appears on the page.
    const first: [keyof FieldErrors, string][] = [
      ["date", "#si-date"],
      ["invoiceNumber", '[data-field="invoiceNumber"]'],
      ["customerId", '[data-field="customer"]'],
      ["dueDate", "#si-due"],
      ["items", '[data-field="firstRate"]'],
    ];
    for (const [key, target] of first) {
      if (errors[key]) return report(errors[key]!, target);
    }

    if (!lockedRecon && !(await confirmYear(invoiceDate))) return;
    setSaving(true);
    try {
      const payload = {
        invoiceNumber: invoiceNumber.trim(),
        invoiceDate,
        dueDate: dueDate || null,
        customerId,
        billType,
        revenueAccountId: revenueAccountId || null,
        projectId: projectId || null,
        lines: lines.filter(isLineComplete).map((l) => ({
          itemId: typed ? null : l.itemId || null,
          description: l.description.trim(),
          rate: parseFloat(l.rate) || 0,
          quantity: parseFloat(l.quantity) || 0,
          discount: parseFloat(l.discount) || 0,
          ...(l.projectId ? { projectId: l.projectId } : {}),
        })),
        payments,
      };

      if (initial && lockedRecon) {
        await updateReconciledSalesInvoice({ invoiceId: initial.invoiceId, customerId, invoiceNumber: invoiceNumber.trim(), dueDate: dueDate || null, revenueAccountId: revenueAccountId || null, reason: changeReason.trim() });
      } else if (initial) {
        await updateSingleInvoice({ ...payload, invoiceId: initial.invoiceId });
      } else {
        await createSingleInvoice(payload);
      }

      draft.clear();
      if (onDone) {
        onDone();
      } else {
        setSaved({
          number: invoiceNumber.trim(),
          date: invoiceDate,
          customer: customers.find((c) => c.id === customerId)?.name ?? "",
          total: grandTotal,
          paid: paidTotal,
          payment: payments[0] ? { accountId: payments[0].accountId, modeId: payments[0].modeId ?? null } : null,
        });
      }
      onDirtyChange?.(false);
      router.refresh();
    } catch (e) {
      reportError(e, SERVER_RULES);
    } finally {
      setSaving(false);
    }
  }

  // Starts the next invoice: blank, or (same date) with the date, bill type and way of paying kept.
  function startAnother(sameDate: boolean) {
    setInvoiceDate(sameDate && saved ? saved.date : today());
    setInvoiceNumberOverride(null);
    setDueDate("");
    setCustomerId("");
    setRevenueAccountId("");
    if (!sameDate) setBillType("taxable");
    setLines(Array.from({ length: MIN_LINES }, emptyLine));
    setPayments([]);
    setCarryPay(sameDate ? saved?.payment ?? null : null);
    setSaved(null);
  }

  return (
    <div className="space-y-4">
      <DraftBanner draft={draft} what="an invoice" onRestore={restoreDraft} />
      {lockedRecon && (
        <p className="rounded-md border border-[var(--warning-border)] bg-[var(--warning-bg)] px-3 py-2 text-xs text-[var(--warning-text)]">
          This invoice has been reconciled, so its date, items, VAT, totals and payments are locked. You can still change the customer, revenue account, invoice number and due date. Moving it to another customer or revenue account is recorded with your reason.
        </p>
      )}
      <section className="rounded-lg border border-gray-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-semibold text-gray-900">Invoice Details</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-5">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Date</label>
            <DatePicker id="si-date" disabled={lockedRecon} max={today()} value={invoiceDate} onChange={(v) => {
                setInvoiceDate(v);
                if (fieldErrors.date) setFieldErrors((p) => ({ ...p, date: undefined }));
              }} className={fieldErrors.date ? inputErrCls : inputCls} />
            {openingDateNotice}
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Invoice Number</label>
            <input
              data-field="invoiceNumber"
              value={invoiceNumber}
              onChange={(e) => {
                setInvoiceNumberOverride(e.target.value);
                if (fieldErrors.invoiceNumber) setFieldErrors((p) => ({ ...p, invoiceNumber: undefined }));
              }}
              className={fieldErrors.invoiceNumber ? inputErrCls : inputCls}
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">
              Customer {!customerId && <span className="text-gray-400">(optional when paid in full)</span>}
            </label>
            <div data-field="customer" data-opens>
              <CustomerSelect
                value={customerId}
                options={customers}
                onChange={(id) => {
                  setCustomerId(id);
                  if (fieldErrors.customerId) setFieldErrors((p) => ({ ...p, customerId: undefined }));
                }}
                onAdded={addCustomer}
                className={fieldErrors.customerId ? inputErrCls : inputCls}
              />
            </div>
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Due Date (optional)</label>
            <DatePicker
              id="si-due"
              min={invoiceDate}
              value={dueDate}
              onChange={(v) => {
                setDueDate(v);
                if (fieldErrors.dueDate) setFieldErrors((p) => ({ ...p, dueDate: undefined }));
              }}
              className={fieldErrors.dueDate ? inputErrCls : inputCls}
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Bill Type</label>
            <select value={billType} onChange={(e) => setBillType(e.target.value as SalesBillType)} disabled={lockedRecon} className={inputCls}>
              <option value="taxable">Taxable</option>
              <option value="zero_rated">Zero-rated</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Revenue Account (optional)</label>
            <RevenueAccountSelect value={revenueAccountId} onChange={setRevenueAccountId} className={inputCls} blankLabel={typed ? "Sales Revenue" : "Item's account, else Sales Revenue"} />
          </div>
          <ProjectSelect value={projectId} onChange={setProjectId} disabled={lockedRecon} hint={lockedRecon ? "The project can't be changed once the invoice has been reconciled." : undefined} />
          {lockedRecon && (
            <div className="sm:col-span-5">
              <label className="block text-xs text-gray-500 mb-1">Reason for the change</label>
              <input value={changeReason} onChange={(e) => setChangeReason(e.target.value)} placeholder="Needed if you change the customer or revenue account" className={inputCls} />
            </div>
          )}
        </div>
      </section>

      <section className="rounded-lg border border-gray-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-semibold text-gray-900">{typed ? "Invoice lines" : "Invoice Items"}</h2>
        <fieldset disabled={lockedRecon} className="min-w-0 border-0 p-0">

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-center text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
              <tr>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">{typed ? "Description" : "Item"}</th>
                {showLineProjects && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Project</th>}
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Rate</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Qty</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Gross</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Discount</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Taxable</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">VAT</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Total</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs whitespace-nowrap"></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, i) => {
                const c = computedLines[i];
                return (
                  <tr key={i} className="border-b border-line transition-colors hover:bg-hover">
                    <td className="px-1 py-1 text-center">
                      {typed ? (
                        <LineDescription value={line.description} suggestions={items} lineNumber={i + 1} onChange={(text, match) => typeDescription(i, text, match)} />
                      ) : (
                      <ItemSelect
                        value={line.itemId}
                        options={items}
                        placeholder="Custom"
                        onChange={(id) => updateLine(i, "itemId", id)}
                        onAdded={(it) => {
                          const item = { id: it.id, name: it.name, sellingPrice: it.sellingPrice };
                          addItem(item);
                          updateLine(i, "itemId", it.id, item);
                        }}
                        className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-[250px]"
                      />
                      )}
                    </td>
                    {showLineProjects && (
                      <td className="px-1 py-1 text-center">
                        <select aria-label={`Line ${i + 1} project`} value={line.projectId ?? ""} disabled={lockedRecon} onChange={(e) => updateLine(i, "projectId", e.target.value)} className={`w-[150px] ${cellInputCls}`}>
                          <option value="">Same as invoice</option>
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
                        data-field={i === 0 ? "firstRate" : undefined}
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.rate}
                        onChange={(e) => updateLine(i, "rate", e.target.value)}
                        className={`w-20 ${cellInputCls}`}
                      />
                    </td>
                    <td className="px-1 py-1 text-center">
                      <AmountInput bare
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.quantity}
                        onChange={(e) => updateLine(i, "quantity", e.target.value)}
                        className={`w-16 ${cellInputCls}`}
                      />
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className={`mx-auto w-20 ${calculatedCellCls}`}>{fmt(c.gross)}</div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <AmountInput bare
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.discount}
                        onChange={(e) => updateLine(i, "discount", e.target.value)}
                        className={`w-20 ${cellInputCls}`}
                      />
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className={`mx-auto w-20 ${calculatedCellCls}`}>{fmt(c.taxable)}</div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className={`mx-auto w-20 ${calculatedCellCls}`}>{fmt(c.vat)}</div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className={`mx-auto w-20 rounded bg-gray-50 px-1.5 py-1 text-sm text-center font-medium text-gray-900`}>
                        {fmt(c.total)}
                      </div>
                    </td>
                    <td className="px-1 py-1">
                      <button
                        type="button"
                        onClick={() => handleDeleteLine(i)}
                        className="text-xs text-gray-400 hover:text-red-600"
                      >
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
          {typed ? "+ Add line" : "+ Add Item"}
        </button>
        </fieldset>
      </section>

      <div className="flex flex-wrap gap-4">
        <section className="w-72 rounded-lg border border-gray-200 bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold text-gray-900">Invoice Summary</h2>
          <div className="space-y-1 text-sm text-gray-900">
            <div className="flex items-center justify-between">
              <span className="text-gray-500">Gross</span>
              <span>{fmt(grandGross)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-gray-500">Discount</span>
              <span>{fmt(grandDiscount)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-gray-500">Taxable</span>
              <span>{fmt(grandTaxable)}</span>
            </div>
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
              <span
                className={
                  paymentStatus === "Paid"
                    ? "font-medium text-green-700"
                    : paymentStatus === "Partially paid"
                      ? "font-medium text-amber-700"
                      : "font-medium text-gray-500"
                }
              >
                {paymentStatus}
              </span>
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
          <button
            type="button"
            onClick={onDone}
            disabled={saving}
            className="rounded text-gray-500 hover:text-gray-700 text-sm px-2 py-1.5 disabled:opacity-50"
          >
            Cancel
          </button>
        )}
      </div>

      {showPayment && (
        <PaymentModal
          grandTotal={grandTotal}
          cashBankAccounts={cashBankAccounts}
          allCustomers={customers}
          customerBalances={customerBalances}
          initialCustomerId={customerId}
          initialLines={payments.length > 0 || !carryPay ? payments : [{ accountId: carryPay.accountId, modeId: carryPay.modeId, amount: grandTotal }]}
          saving={false}
          onCancel={() => setShowPayment(false)}
          onConfirm={(p) => {
            setPayments(p);
            setShowPayment(false);
          }}
        />
      )}

      {saved && (
        <SavedScreen
          title="Invoice saved"
          number={saved.number}
          rows={[
            { label: "Date", value: <D value={saved.date} /> },
            ...(saved.customer ? [{ label: "Customer", value: saved.customer }] : []),
            { label: "Invoice total", value: <Amount value={saved.total} /> },
            { label: saved.paid > 0 && saved.paid < saved.total ? "Received so far" : "Received", value: saved.paid > 0 ? <Amount value={saved.paid} /> : "Not yet: owed" },
          ]}
          onDone={() => {
            startAnother(false);
            showInvoices();
          }}
          onAnother={() => startAnother(false)}
          onSameDate={() => startAnother(true)}
        />
      )}

      {dialog}
    </div>
  );
}
