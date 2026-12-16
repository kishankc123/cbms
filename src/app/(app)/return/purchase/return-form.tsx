"use client";

import { useConfirmYear } from "@/components/fiscal-years-provider";
import { useEffect, useState } from "react";
import { useOpeningDateGuard } from "@/components/inventory/opening-date";
import { useRouter } from "next/navigation";
import { useWithAdded } from "@/components/quick-add/use-with-added";
import { SupplierSelect, ItemSelect } from "@/components/quick-add/pickers";
import { LineDescription } from "@/components/line-description";
import { useProjectChoices } from "@/components/project-select";
import { createPurchaseReturn } from "./actions";

import { useProblem, type FieldRules } from "@/components/problem-dialog";
import { DatePicker } from "@/components/calendar/date-picker";
import { todayIso } from "@/lib/calendar";
import { PurchaseGroupSelect } from "@/components/purchase-group-select";
import { hasGroups, lineGroups, startingGroup } from "@/lib/ledger/purchase-group-rules";
import type { PurchaseGroups } from "@/lib/ledger/cost-groups";
import { AmountInput } from "@/components/ui/amount-input";
import { LINE_TREATMENTS, isTreatment, lineVatRate, splitByTreatment, type LineTreatment } from "@/lib/purchases/vat-lines";
type Vendor = { id: string; name: string };
type Item = { id: string; name: string; purchasePrice: string; purchaseVatTreatment?: string; cogsAccountId?: string | null };

type LineRow = {
  itemId: string;
  description: string;
  rate: string;
  quantity: string;
  discount: string;
  /** On a return of a VAT bill: whether the line carried VAT. */
  taxTreatment: LineTreatment;
  /** Typed lines, with project accounting on: the project the original cost was on. */
  projectId?: string;
  /** Typed lines: the group the goods were booked to when bought. */
  categoryId?: string;
};

const MIN_LINES = 4;
const fmt = (n: number) => n.toFixed(2);
const today = () => todayIso();
const emptyLine = (): LineRow => ({ itemId: "", description: "", rate: "", quantity: "", discount: "0", taxTreatment: "taxable" });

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

function isLineComplete(line: LineRow) {
  return Boolean((parseFloat(line.rate) || 0) > 0 && (parseFloat(line.quantity) || 0) > 0);
}

function isLineTouched(line: LineRow) {
  return Boolean(line.itemId || line.description.trim() || line.rate || (parseFloat(line.quantity) || 0) > 0);
}

// Which field a message from the server is about, so the cursor can be put there after the message is read.
const SERVER_RULES: FieldRules = [
  [/closed period|date|inventory opening date/i, "#rt-date"],
  [/note number|already used/i, '[data-field="noteNumber"]'],
  [/supplier/i, '[data-field="party"]'],
  [/item|line|stock|rate|quantity|invoice/i, '[data-field="firstRate"]'],
];

type FieldErrors = { noteNumber?: string; date?: string; vendorId?: string; items?: string };

const inputCls =
  "w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]";
const inputErrCls =
  "w-full rounded border border-red-400 bg-white px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red-400";
const cellInputCls =
  "rounded border border-gray-300 bg-white px-1.5 py-1 text-sm text-center focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]";
const calculatedCellCls = "rounded bg-gray-50 px-1.5 py-1 text-sm text-center text-gray-600";

// The credit note form: the single invoice format (header, item lines, summary, Save) for a purchase return.
export function PurchaseReturnForm({
  vendors: vendorsProp,
  items: itemsProp,
  trackCogs,
  hasOldStock,
  groups,
  lastGroups,
  suggestions,
  vatRate,
  onDirtyChange,
}: {
  vendors: Vendor[];
  items: Item[];
  /** Whether lines are picked as stock items. Off: they are typed. */
  trackCogs: boolean;
  /** Goods bought while Track COGS was on are still held in stock, so they can be returned as items. */
  hasOldStock: boolean;
  /** The groups typed goods can come off, and the one last used for each supplier. */
  groups: PurchaseGroups;
  lastGroups: Record<string, string>;
  suggestions: Item[];
  vatRate: number;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const router = useRouter();
  // Options plus anything just created with "Add new" (the server list catches up after a refresh).
  const [vendors, addVendor] = useWithAdded(vendorsProp);
  const [items, addItem] = useWithAdded(itemsProp);
  const [noteDate, setNoteDate] = useState(today());
  const [noteNumber, setNoteNumber] = useState("");
  const [vendorId, setVendorId] = useState("");
  const [lines, setLines] = useState<LineRow[]>(() => Array.from({ length: MIN_LINES }, emptyLine));
  const [withVat, setWithVat] = useState(false);
  const [oldStock, setOldStock] = useState(false);
  const typed = !trackCogs && !oldStock;
  const projectChoices = useProjectChoices();
  const showLineProjects = typed && Boolean(projectChoices && projectChoices.length > 0);
  const confirmYear = useConfirmYear();
  const [saving, setSaving] = useState(false);
  // Problems are shown in a dialog that says why; closing it puts the cursor in the field that needs attention.
  const { report, reportError, dialog } = useProblem();
  const [savedMessage, setSavedMessage] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  useEffect(() => {
    if (!onDirtyChange) return;
    const dirty = Boolean(noteNumber.trim() || vendorId || lines.some(isLineTouched));
    onDirtyChange(dirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteNumber, vendorId, lines]);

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
            taxTreatment: item && isTreatment(item.purchaseVatTreatment) ? item.purchaseVatTreatment : "taxable",
          };
        }
        return { ...l, [field]: value };
      })
    );
  }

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

  const showGroups = typed && hasGroups(groups.choices);
  const lineGroup = lineGroups(lines.map((l) => l.categoryId), startingGroup(groups.choices, lastGroups[vendorId]));
  const computedLines = lines.map((l) => computeLine(l, withVat ? vatRate : 0));
  const grandGross = computedLines.reduce((s, c) => s + c.gross, 0);
  const split = splitByTreatment(withVat ? "vat" : "none", computedLines.map((c, i) => ({ taxable: c.taxable, taxTreatment: lines[i].taxTreatment })));
  const grandVat = computedLines.reduce((s, c) => s + c.vat, 0);
  const grandTotal = computedLines.reduce((s, c) => s + c.total, 0);
  const grandDiscount = lines.reduce((s, l) => s + (parseFloat(l.discount) || 0), 0);

  // A document dated before the Inventory Opening Date can't move stock: say so at once, and ask what to do when saving.
  const { guard: guardOpeningDate, notice: openingDateNotice } = useOpeningDateGuard(noteDate, !typed && lines.some((l) => Boolean(l.itemId)));

  async function performSave() {
    if (!guardOpeningDate()) return;
    const errors: FieldErrors = {};
    if (!noteNumber.trim()) errors.noteNumber = "Credit note number is required.";
    if (!noteDate) errors.date = "Please enter the date.";
    if (!vendorId) errors.vendorId = "Please select a supplier.";
    if (!lines.some(isLineComplete)) errors.items = "Add at least one line with a valid rate and quantity.";
    setFieldErrors(errors);
    // The first problem, in the order it appears on the page.
    const first: [keyof FieldErrors, string][] = [
      ["date", "#rt-date"],
      ["noteNumber", '[data-field="noteNumber"]'],
      ["vendorId", '[data-field="party"]'],
      ["items", '[data-field="firstRate"]'],
    ];
    for (const [key, target] of first) {
      if (errors[key]) return report(errors[key]!, target);
    }

    const noGroup = showGroups ? lines.findIndex((l, i) => isLineComplete(l) && !lineGroup[i]) : -1;
    if (noGroup >= 0) return report(`Line ${noGroup + 1}: choose the group these goods were bought under.`, `[data-field="group-${noGroup}"]`);

    if (!(await confirmYear(noteDate))) return;
    setSaving(true);
    try {
      await createPurchaseReturn({
        noteNumber: noteNumber.trim(),
        noteDate,
        vendorId,
        withVat,
        ...(!trackCogs && oldStock ? { oldStock: true } : {}),
        lines: lines.map((l, i) => ({ ...l, categoryId: lineGroup[i] })).filter(isLineComplete).map((l) => ({
          itemId: typed ? null : l.itemId || null,
          description: l.description.trim(),
          rate: parseFloat(l.rate) || 0,
          quantity: parseFloat(l.quantity) || 0,
          discount: parseFloat(l.discount) || 0,
          ...(withVat && l.taxTreatment !== "taxable" ? { taxTreatment: l.taxTreatment } : {}),
          ...(typed && l.categoryId ? { categoryId: l.categoryId } : {}),
          ...(typed && l.projectId ? { projectId: l.projectId } : {}),
        })),
      });

      setNoteDate(today());
      setNoteNumber("");
      setVendorId("");
      setLines(Array.from({ length: MIN_LINES }, emptyLine));
      setSavedMessage(true);
      setTimeout(() => setSavedMessage(false), 2500);
      onDirtyChange?.(false);
      router.refresh();
    } catch (e) {
      reportError(e, SERVER_RULES);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-gray-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-semibold text-gray-900">Debit Note Details</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Date</label>
            <DatePicker id="rt-date" max={today()} value={noteDate} onChange={(v) => {
                setNoteDate(v);
                if (fieldErrors.date) setFieldErrors((p) => ({ ...p, date: undefined }));
              }} className={fieldErrors.date ? inputErrCls : inputCls} />
            {openingDateNotice}
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Debit Note Number</label>
            <input
              data-field="noteNumber"
              value={noteNumber}
              onChange={(e) => {
                setNoteNumber(e.target.value);
                if (fieldErrors.noteNumber) setFieldErrors((p) => ({ ...p, noteNumber: undefined }));
              }}
              className={fieldErrors.noteNumber ? inputErrCls : inputCls}
            />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Supplier</label>
            <div data-field="party" data-opens>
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
            <label className="block text-xs text-gray-500 mb-1">Original bill</label>
            <select value={withVat ? "vat" : "none"} onChange={(e) => setWithVat(e.target.value === "vat")} className={inputCls}>
              <option value="none">Without VAT</option>
              <option value="vat">VAT bill</option>
            </select>
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-gray-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-semibold text-gray-900">Returned Items</h2>
        {!trackCogs && hasOldStock && (
          <label className="mb-3 flex items-start gap-2 text-[13px] text-ink">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={oldStock}
              onChange={(e) => {
                setOldStock(e.target.checked);
                setLines(Array.from({ length: MIN_LINES }, emptyLine));
              }}
            />
            <span>
              Old stock items: these goods were bought while Track COGS was on and are held in stock
              <span className="block text-xs text-ink-2">Pick the items. They leave stock and come off Inventory.</span>
            </span>
          </label>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-center text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
              <tr>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">{typed ? "Description" : "Item"}</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Rate</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Qty</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Gross</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Discount</th>
                {withVat && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">VAT</th>}
                {showGroups && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Group</th>}
                {showLineProjects && <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Project</th>}
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">Amount</th>
                <th className="px-1.5 py-1.5 font-semibold text-xs text-center whitespace-nowrap">VAT amount</th>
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
                        <LineDescription value={line.description} suggestions={suggestions} lineNumber={i + 1} onChange={(text, match) => typeDescription(i, text, match)} />
                      ) : (
                      <ItemSelect
                        value={line.itemId}
                        options={items}
                        placeholder="Custom"
                        onChange={(id) => updateLine(i, "itemId", id)}
                        onAdded={(it) => {
                          const item = { id: it.id, name: it.name, purchasePrice: it.purchasePrice };
                          addItem(item);
                          updateLine(i, "itemId", it.id, item);
                        }}
                        className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-48"
                      />
                      )}
                    </td>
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
                    {withVat && (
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
                        <PurchaseGroupSelect value={lineGroup[i]} groups={groups} onChange={(v) => updateLine(i, "categoryId", v)} aria-label={`Line ${i + 1} group`} data-field={`group-${i}`} className={`w-[150px] ${cellInputCls}`} />
                      </td>
                    )}
                    {showLineProjects && (
                      <td className="px-1 py-1 text-center">
                        <select aria-label={`Line ${i + 1} project`} value={line.projectId ?? ""} onChange={(e) => updateLine(i, "projectId", e.target.value)} className={`w-[150px] ${cellInputCls}`}>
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
      </section>

      <div className="flex flex-wrap gap-4">
        <section className="w-72 rounded-lg border border-gray-200 bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold text-gray-900">Debit Note Summary</h2>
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
              <span className="text-gray-500">{withVat ? "Taxable amount" : "Amount"}</span>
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
        <p className="max-w-md self-end text-xs text-gray-500">
          Posts to the Chart of Accounts: the supplier&apos;s payable account (debit), {typed ? "Purchases" : "Inventory 1200"} and Tax Receivable 1300 (credit).{typed ? "" : " Stock is reduced."}
        </p>
      </div>

      <div className="flex items-center justify-end gap-3">
        {savedMessage && <span className="text-xs text-green-600">Saved</span>}
        <button
          type="button"
          onClick={performSave}
          disabled={saving}
          className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save"}
        </button>
      </div>


      {dialog}
    </div>
  );
}
