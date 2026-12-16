"use client";

import { useConfirmYear } from "@/components/fiscal-years-provider";
import { useEffect, useState } from "react";
import { useOpeningDateGuard } from "@/components/inventory/opening-date";
import { useRouter } from "next/navigation";
import { useProjectChoices } from "@/components/project-select";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { okToChange } from "../suppliers/reconcile/confirm-change";
import { useWithAdded } from "@/components/quick-add/use-with-added";
import { SupplierSelect, ItemSelect } from "@/components/quick-add/pickers";
import { LineDescription } from "@/components/line-description";
import { invoiceRequirements } from "@/lib/purchases/invoice-requirements";
import { BillAvailableToggle } from "@/components/bill-available-toggle";
import { useProblem } from "@/components/problem-dialog";
import { createPurchaseInvoice, updatePurchaseInvoice, updateReconciledPurchaseBill, type CashBillType } from "./actions";
import { SavedScreen } from "@/components/saved-screen";
import { Amount } from "@/components/ui/data-table";
import { D } from "@/components/calendar/date-text";
import { InvoicePaymentModal } from "./invoice-payment-modal";

import { DatePicker } from "@/components/calendar/date-picker";
import { todayIso } from "@/lib/calendar";
import { PurchaseGroupSelect } from "@/components/purchase-group-select";
import { hasGroups, lineGroups, startingGroup } from "@/lib/ledger/purchase-group-rules";
import type { PurchaseGroups } from "@/lib/ledger/cost-groups";
import { AmountInput } from "@/components/ui/amount-input";
import { LINE_TREATMENTS, isTreatment, lineVatRate, splitByTreatment, type LineTreatment } from "@/lib/purchases/vat-lines";
type Vendor = { id: string; name: string };
type Item = { id: string; name: string; purchasePrice: string; purchaseVatTreatment?: string; cogsAccountId?: string | null };
type CashBankGroup = { id: string; code: string; name: string; children: { id: string; code: string; name: string }[] };
type PaymentLine = { accountId: string; amount: number; modeId?: string | null };

type LineRow = {
  itemId: string;
  /** Typed lines only: the purchase group picked for the line. Blank, it follows the line above, or the supplier's last group. */
  categoryId?: string;
  description: string;
  rate: string;
  quantity: string;
  discount: string;
  /** On a VAT bill: whether the line carries VAT. */
  taxTreatment: LineTreatment;
  /** Typed lines only, with project accounting on: the project this line's cost goes to. */
  projectId?: string;
};

const BILL_TYPE_OPTIONS: { value: CashBillType; label: string }[] = [
  { value: "no_bill", label: "No bill" },
  { value: "vat", label: "VAT" },
  { value: "pan", label: "PAN" },
  { value: "estimate", label: "Estimate" },
];

const MIN_LINES = 4;
const fmt = (n: number) => n.toFixed(2);
const today = () => todayIso();
const emptyLine = (): LineRow => ({ itemId: "", description: "", rate: "", quantity: "", discount: "0", taxTreatment: "taxable" });

// VAT only applies when the invoice is marked as a VAT bill — a PAN,
// Estimate, or No bill invoice books the taxable amount with no VAT.
function computeLine(line: LineRow, vatRate: number, billType: string) {
  const rate = parseFloat(line.rate) || 0;
  const quantity = parseFloat(line.quantity) || 0;
  const discount = parseFloat(line.discount) || 0;
  const gross = rate * quantity;
  const taxable = Math.max(gross - discount, 0);
  const vat = taxable * (lineVatRate(billType, line.taxTreatment, vatRate) / 100);
  const total = taxable + vat;
  return { gross, taxable, vat, total };
}

function isLineComplete(line: LineRow) {
  return Boolean((parseFloat(line.rate) || 0) > 0 && (parseFloat(line.quantity) || 0) > 0);
}

function isLineTouched(line: LineRow) {
  return Boolean(line.itemId || line.description.trim() || line.rate || (parseFloat(line.quantity) || 0) > 0);
}

export type InitialInvoice = {
  billId: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate?: string | null;
  billAvailable?: boolean | null;
  vendorId: string;
  billType: CashBillType;
  lines: { itemId: string | null; categoryId?: string | null; description: string; rate: number; quantity: number; discount: number; taxTreatment?: LineTreatment; projectId?: string | null }[];
  payments: PaymentLine[];
  /** A purchase recorded by amount, waiting for its items: the amount it was recorded with. The items should add up to it. */
  pendingTotal?: number | null;
  /** A line of it was matched to a bank statement or ticked in a cash reconciliation: its date, items and payments are locked. */
  reconciled?: boolean;
};

type FieldErrors = { invoiceNumber?: string; date?: string; dueDate?: string; vendorId?: string; items?: string };

const inputCls =
  "w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]";
const inputErrCls =
  "w-full rounded border border-red-400 bg-white px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red-400";
const cellInputCls =
  "rounded border border-gray-300 bg-white px-1.5 py-1 text-sm text-center focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]";
const calculatedCellCls = "rounded bg-gray-50 px-1.5 py-1 text-sm text-center text-gray-600";

const NO_GROUPS: PurchaseGroups = { choices: [], all: [] };

export function PurchaseInvoiceForm({
  vendors: vendorsProp,
  items: itemsProp,
  typed = false,
  groups = NO_GROUPS,
  lastGroups = {},
  suggestions = [],
  cashBankAccounts,
  vatRate,
  initial,
  onDone,
  onFinished,
  onDirtyChange,
}: {
  vendors: Vendor[];
  items: Item[];
  /** Lines are typed as text and not linked to stock items (Track COGS off, or a bill saved that way). */
  typed?: boolean;
  /** Where typed lines are booked. With stock items, only used to show the group of each. */
  groups?: PurchaseGroups;
  /** The group last used for each supplier. */
  lastGroups?: Record<string, string>;
  /** Product names offered while typing a line. */
  suggestions?: Item[];
  cashBankAccounts: CashBankGroup[];
  vatRate: number;
  initial?: InitialInvoice;
  onDone?: () => void;
  /** A new invoice was saved and the person is finished entering: go back to the list. */
  onFinished?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const router = useRouter();
  // Options plus anything just created with "Add new" (the server list catches up after a refresh).
  const [vendors, addVendor] = useWithAdded(vendorsProp);
  const [items, addItem] = useWithAdded(itemsProp);
  const [invoiceDate, setInvoiceDate] = useState(initial?.invoiceDate ?? today());
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? "");
  const [billAvailable, setBillAvailable] = useState(initial?.billAvailable ?? true);
  const [invoiceNumber, setInvoiceNumber] = useState(initial?.invoiceNumber ?? "");
  const [vendorId, setVendorId] = useState(initial?.vendorId ?? "");
  const [billType, setBillType] = useState<CashBillType>(initial?.billType ?? "no_bill");
  // Reconciled: the date, bill type, items and payments are locked; the supplier, bill number, due date and bill in hand can still change, with a reason when the supplier changes.
  const lockedRecon = Boolean(initial?.reconciled);
  // Typed lines (Track COGS off) are costs: each can go to a project. Stocked lines go to Inventory, which carries none.
  const projectChoices = useProjectChoices((initial?.lines ?? []).map((l) => l.projectId ?? "").filter(Boolean));
  const showLineProjects = typed && Boolean(projectChoices && projectChoices.length > 0);
  const [changeReason, setChangeReason] = useState("");
  const [lines, setLines] = useState<LineRow[]>(() =>
    initial && initial.lines.length > 0
      ? initial.lines.map((l) => ({
          itemId: l.itemId ?? "",
          categoryId: l.categoryId ?? undefined,
          description: l.description,
          rate: String(l.rate),
          quantity: String(l.quantity),
          discount: String(l.discount),
          taxTreatment: l.taxTreatment ?? "taxable",
          projectId: l.projectId ?? undefined,
        }))
      : Array.from({ length: MIN_LINES }, emptyLine)
  );
  const [payments, setPayments] = useState<PaymentLine[]>(initial?.payments ?? []);
  // Adding items to a purchase recorded by amount: the person can say the recorded amount was wrong and the items' total should stand.
  const [acceptDifferent, setAcceptDifferent] = useState(false);
  const [showPayment, setShowPayment] = useState(false);
  const confirmYear = useConfirmYear();
  const [saving, setSaving] = useState(false);
  // Problems are shown in a dialog that says why; closing it puts the cursor in the field that needs attention.
  const { report, dialog } = useProblem();
  const ask = useConfirm();
  const [saved, setSaved] = useState<{ number: string; date: string; supplier: string; total: number; paid: number; payment: { accountId: string; modeId: string | null } | null } | null>(null);
  // How the last invoice was paid: offered again the next time Record Payment is opened.
  const [carryPay, setCarryPay] = useState<{ accountId: string; modeId: string | null } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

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
    const dirty = Boolean(
      invoiceNumber.trim() ||
        vendorId ||
        payments.length > 0 ||
        lines.some(isLineTouched) ||
        (initial && invoiceDate !== initial.invoiceDate)
    );
    onDirtyChange(dirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceNumber, vendorId, payments, lines]);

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
            rate: item ? item.purchasePrice : l.rate,
            taxTreatment: item && isTreatment(item.purchaseVatTreatment) ? item.purchaseVatTreatment : l.taxTreatment,
          };
        }
        return { ...l, [field]: value };
      })
    );
  }

  // A typed line that names a product takes its price and VAT choice, where those are still untouched.
  function typeDescription(i: number, text: string, match: Item | undefined) {
    setLines((prev) =>
      prev.map((l, idx) =>
        idx !== i ? l : { ...l, description: text, ...(match?.cogsAccountId && !l.categoryId && groups.choices.some((g) => g.id === match.cogsAccountId) ? { categoryId: match.cogsAccountId } : {}), ...(match && !l.rate ? { rate: match.purchasePrice, taxTreatment: isTreatment(match.purchaseVatTreatment) ? match.purchaseVatTreatment : l.taxTreatment } : {}) }
      )
    );
  }

  function handleAddLine() {
    setLines((prev) => [...prev, emptyLine()]);
  }

  function handleDeleteLine(i: number) {
    setLines((prev) => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : prev));
  }

  // Typed lines go to a purchase group. With stock items it is the item's own group, and only shown.
  const showGroups = typed && (hasGroups(groups.choices) || lines.some((l) => l.categoryId && !groups.choices.some((g) => g.id === l.categoryId)));
  const lineGroup = lineGroups(lines.map((l) => l.categoryId), startingGroup(groups.choices, lastGroups[vendorId]));
  const itemGroup = (itemId: string) => groups.choices.find((g) => g.id === items.find((it) => it.id === itemId)?.cogsAccountId)?.name ?? "Cost of Goods Sold";
  const showItemGroup = !typed && hasGroups(groups.choices);

  // A VAT bill can mix goods that carry VAT with zero-rated and exempt ones, so every line of one has its own choice.
  const showTreatment = billType === "vat";
  const computedLines = lines.map((l) => computeLine(l, vatRate, billType));
  const split = splitByTreatment(billType, computedLines.map((c, i) => ({ taxable: c.taxable, taxTreatment: lines[i].taxTreatment })));
  const grandGross = computedLines.reduce((s, c) => s + c.gross, 0);
  const grandVat = computedLines.reduce((s, c) => s + c.vat, 0);
  const grandTotal = computedLines.reduce((s, c) => s + c.total, 0);
  const grandDiscount = lines.reduce((s, l) => s + (parseFloat(l.discount) || 0), 0);
  const showDiscount = true;
  const paidTotal = payments.reduce((s, p) => s + p.amount, 0);
  const remaining = Math.max(grandTotal - paidTotal, 0);
  // A non-VAT bill paid in full needs no supplier and no invoice number; a VAT bill or an unpaid balance does.
  const needs = invoiceRequirements({ billType, total: grandTotal, paid: paidTotal });
  const paymentStatus = paidTotal <= 0 ? "Unpaid" : remaining <= 0.005 ? "Paid" : "Partially paid";

  // A document dated before the Inventory Opening Date can't move stock: say so at once, and ask what to do when saving.
  const { guard: guardOpeningDate, notice: openingDateNotice } = useOpeningDateGuard(invoiceDate, !typed && lines.some((l) => Boolean(l.itemId)));

  async function performSave() {
    if (!guardOpeningDate()) return;
    const errors: FieldErrors = {};
    const first: { message: string; target: string }[] = [];
    if (!invoiceDate) {
      errors.date = "Please enter the invoice date.";
      first.push({ message: errors.date, target: "#inv-date" });
    }
    if (needs.numberRequired && !invoiceNumber.trim()) {
      errors.invoiceNumber = `Invoice number is required: ${needs.reason}.`;
      first.push({ message: errors.invoiceNumber, target: '[data-field="invoiceNumber"]' });
    }
    if (needs.supplierRequired && !vendorId) {
      errors.vendorId = `Please select a supplier: ${needs.reason}.`;
      first.push({ message: errors.vendorId, target: '[data-field="supplier"]' });
    }
    if (dueDate && dueDate < invoiceDate) {
      errors.dueDate = "The due date can't be before the invoice date.";
      first.push({ message: errors.dueDate, target: "#inv-due" });
    }
    if (!lines.some(isLineComplete)) {
      errors.items = "Add at least one line with a valid rate and quantity.";
      first.push({ message: errors.items, target: '[data-field="items"]' });
    }
    const noGroup = showGroups ? lines.findIndex((l, i) => isLineComplete(l) && !lineGroup[i]) : -1;
    if (noGroup >= 0) first.push({ message: `Line ${noGroup + 1}: choose the group this purchase belongs to.`, target: `[data-field="group-${noGroup}"]` });
    setFieldErrors(errors);
    if (first.length > 0) return report(first[0].message, first[0].target);

    if (initial && !(await okToChange(ask, "bill", initial.billId))) return;
    if (!lockedRecon && !(await confirmYear(invoiceDate))) return;
    setSaving(true);
    try {
      const payload = {
        invoiceNumber: invoiceNumber.trim(),
        invoiceDate,
        dueDate: dueDate || null,
        billAvailable,
        vendorId,
        billType,
        lines: lines.map((l, i) => ({ ...l, categoryId: typed ? lineGroup[i] : undefined })).filter(isLineComplete).map((l) => ({
          itemId: typed ? null : l.itemId || null,
          ...(typed && l.categoryId ? { categoryId: l.categoryId } : {}),
          ...(typed && l.projectId ? { projectId: l.projectId } : {}),
          description: l.description.trim(),
          rate: parseFloat(l.rate) || 0,
          quantity: parseFloat(l.quantity) || 0,
          discount: parseFloat(l.discount) || 0,
          ...(billType === "vat" && l.taxTreatment !== "taxable" ? { taxTreatment: l.taxTreatment } : {}),
        })),
        payments,
      };

      let savedNumber = "";
      if (initial && lockedRecon) {
        await updateReconciledPurchaseBill({ billId: initial.billId, vendorId, billNumber: invoiceNumber.trim(), dueDate: dueDate || null, billAvailable, reason: changeReason.trim() });
      } else if (initial) {
        await updatePurchaseInvoice({ ...payload, billId: initial.billId, ...(initial.pendingTotal != null && acceptDifferent ? { acceptDifferentTotal: true } : {}) });
      } else {
        savedNumber = (await createPurchaseInvoice(payload)).billNumber;
      }

      if (onDone) {
        onDone();
      } else {
        setSaved({
          number: savedNumber,
          date: invoiceDate,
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
        [/closed period|invoice date/i, "#inv-date"],
        [/already recorded|invoice number/i, '[data-field="invoiceNumber"]'],
        [/due date/i, "#inv-due"],
        [/supplier/i, '[data-field="supplier"]'],
        [/Cash or Bank|payment/i, '[data-field="pay"]'],
        [/item line|at least one line|in stock|add up to/i, '[data-field="items"]'],
      ];
      report(message, rules.find(([re]) => re.test(message))?.[1] ?? null);
    } finally {
      setSaving(false);
    }
  }

  // Starts the next invoice: blank, or (same date) with the date, bill type and way of paying kept.
  function startAnother(sameDate: boolean) {
    setInvoiceDate(sameDate && saved ? saved.date : today());
    setInvoiceNumber("");
    setDueDate("");
    setBillAvailable(true);
    setVendorId("");
    if (!sameDate) setBillType("no_bill");
    setLines(Array.from({ length: MIN_LINES }, emptyLine));
    setPayments([]);
    setCarryPay(sameDate ? saved?.payment ?? null : null);
    setSaved(null);
  }

  const pendingTotal = initial?.pendingTotal ?? null;
  const difference = pendingTotal === null ? 0 : Math.round((grandTotal - pendingTotal) * 100) / 100;

  return (
    <div className="space-y-4">
      {lockedRecon && (
        <p className="rounded-md border border-[var(--warning-border)] bg-[var(--warning-bg)] px-3 py-2 text-xs text-[var(--warning-text)]">
          This invoice has been reconciled, so its date, items, VAT, totals and payments are locked. You can still change the supplier, invoice number, due date and whether the bill is in hand. Moving it to another supplier is recorded with your reason.
        </p>
      )}
      {pendingTotal !== null && (
        <section className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p>
            <span className="font-medium">Adding item details.</span> This purchase was recorded as <span className="font-semibold tabular-nums">{fmt(pendingTotal)}</span>. Add the items so they add up to it. Stock comes in when you save.
          </p>
          <p className="tabular-nums">
            Items so far: {fmt(grandTotal)} {Math.abs(difference) > 0.005 ? <span className="font-medium">({difference > 0 ? "over" : "short by"} {fmt(Math.abs(difference))})</span> : <span className="font-medium">(matches)</span>}
          </p>
          {Math.abs(difference) > 0.005 && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={acceptDifferent} onChange={(e) => setAcceptDifferent(e.target.checked)} />
              The recorded amount was wrong: use the items&apos; total instead
            </label>
          )}
        </section>
      )}
      <section className="rounded-lg border border-gray-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-semibold text-gray-900">Invoice Details</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-5">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Date</label>
            <DatePicker id="inv-date" disabled={lockedRecon} max={today()} value={invoiceDate} onChange={(v) => {
                setInvoiceDate(v);
                if (fieldErrors.date) setFieldErrors((p) => ({ ...p, date: undefined }));
              }} className={fieldErrors.date ? inputErrCls : inputCls} />
            {openingDateNotice}
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Invoice Number{needs.numberRequired ? " *" : " (optional)"}</label>
            <input
              data-field="invoiceNumber"
              value={invoiceNumber}
              onChange={(e) => {
                setInvoiceNumber(e.target.value);
                if (fieldErrors.invoiceNumber) setFieldErrors((p) => ({ ...p, invoiceNumber: undefined }));
              }}
              placeholder={needs.numberRequired ? "" : "Generated if left blank"}
              className={fieldErrors.invoiceNumber ? inputErrCls : inputCls}
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Supplier{needs.supplierRequired ? " *" : " (optional)"}</label>
            <div data-field="supplier" data-opens>
            <SupplierSelect
              value={vendorId}
              options={vendors}
              onChange={(id) => {
                setVendorId(id);
                if (fieldErrors.vendorId) setFieldErrors((p) => ({ ...p, vendorId: undefined }));
              }}
              onAdded={addVendor}
              className={fieldErrors.vendorId ? inputErrCls : inputCls}
            />
            </div>
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Due Date (optional)</label>
            <DatePicker
              id="inv-due"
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
        <fieldset disabled={lockedRecon} className="min-w-0 border-0 p-0">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-gray-900">{typed ? "Invoice lines" : "Invoice Items"}</h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-center text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
              <tr>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">{typed ? "Description" : "Item"}</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Rate</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Qty</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Gross</th>
                {showDiscount && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Discount</th>}
                {showTreatment && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">VAT</th>}
                {showGroups && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Group</th>}
                {showLineProjects && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Project</th>}
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Amount</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">VAT amount</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Total</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap"></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, i) => {
                const c = computedLines[i];
                return (
                  <tr key={i} className="border-b border-line transition-colors hover:bg-hover">
                    <td className="px-1 py-1 text-center">
                      {typed ? (
                        <LineDescription value={line.description} suggestions={suggestions} lineNumber={i + 1} onChange={(text, match) => typeDescription(i, text, match)} />
                      ) : (
                      <ItemSelect
                        value={line.itemId}
                        options={items}
                        placeholder="Select product"
                        onChange={(id) => updateLine(i, "itemId", id)}
                        onAdded={(it) => {
                          const item = { id: it.id, name: it.name, purchasePrice: it.purchasePrice };
                          addItem(item);
                          updateLine(i, "itemId", it.id, item);
                        }}
                        className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-[13.35rem]"
                      />
                      )}
                      {showItemGroup && line.itemId && <p className="mt-0.5 text-xs text-ink-2">Cost when sold: {itemGroup(line.itemId)}</p>}
                    </td>
                    <td className="px-1 py-1 text-center">
                      <AmountInput bare
                        type="number"
                        step="0.01"
                        min="0"
                        data-field={i === 0 ? "items" : undefined}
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
                    {showDiscount && (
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
                    {showGroups && (
                      <td className="px-1 py-1 text-center">
                        <PurchaseGroupSelect value={lineGroup[i]} groups={groups} onChange={(v) => updateLine(i, "categoryId", v)} aria-label={`Line ${i + 1} group`} data-field={`group-${i}`} disabled={lockedRecon} className={`w-[150px] ${cellInputCls}`} />
                      </td>
                    )}
                    {showLineProjects && (
                      <td className="px-1 py-1 text-center">
                        <select aria-label={`Line ${i + 1} project`} value={line.projectId ?? ""} disabled={lockedRecon} onChange={(e) => updateLine(i, "projectId", e.target.value)} className={`w-[150px] ${cellInputCls}`}>
                          <option value="">No project</option>
                          {projectChoices?.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </td>
                    )}
                    <td className="px-1 py-1 text-center">
                      <div className={`mx-auto w-20 ${calculatedCellCls}`}>{fmt(c.taxable)}</div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className={`mx-auto w-20 ${calculatedCellCls}`}>{fmt(c.vat)}</div>
                    </td>
                    <td className="px-1 py-1 text-center">
                      <div className="mx-auto w-20 rounded bg-gray-50 px-1.5 py-1 text-sm text-center font-medium text-gray-900">
                        {fmt(c.total)}
                      </div>
                    </td>
                    <td className="px-1 py-1 text-center">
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

      {dialog}

      {saved && (
        <SavedScreen
          title="Purchase saved"
          number={saved.number}
          rows={[
            { label: "Date", value: <D value={saved.date} /> },
            ...(saved.supplier ? [{ label: "Supplier", value: saved.supplier }] : []),
            { label: "Invoice total", value: <Amount value={saved.total} /> },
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
        <InvoicePaymentModal
          total={grandTotal}
          cashBankAccounts={cashBankAccounts}
          initialLines={payments.length > 0 || !carryPay ? payments : [{ accountId: carryPay.accountId, modeId: carryPay.modeId, amount: grandTotal }]}
          saving={false}
          onCancel={() => setShowPayment(false)}
          onConfirm={(p) => {
            setPayments(p);
            setShowPayment(false);
          }}
        />
      )}
    </div>
  );
}
