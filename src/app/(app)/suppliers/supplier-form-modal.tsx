"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useProblem, type FieldRules } from "@/components/problem-dialog";
import { optionalPanError } from "@/lib/pan";
import { PAYEE_TYPES } from "@/lib/compliance/platform-tax-rate-types";

import { AmountInput } from "@/components/ui/amount-input";
type Initial = {
  name: string;
  panNumber: string;
  businessType?: string;
  phone: string;
  details: string;
  openingBalance: number;
};

// Which field a message from the server is about, so the cursor can be put there after the message is read.
const FIELD_RULES: FieldRules = [
  [/PAN|VAT number/i, '[name="panNumber"]'],
  [/opening balance/i, '[name="openingBalance"]'],
  [/phone|contact/i, '[name="phone"]'],
  [/supplier|name/i, '[name="name"]'],
];

export function SupplierFormModal({
  title,
  action,
  supplierId,
  initial,
  trigger,
  open: openProp,
  onOpenChange,
  onCreated,
}: {
  title: string;
  action: (formData: FormData) => unknown;
  supplierId?: string;
  initial?: Initial;
  trigger?: (open: () => void) => ReactNode;
  /** Controlled mode (used by the "+ Add new" inside a dropdown): the parent decides when it is open. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Called with the saved record when a new one is created (so a form can fill the field with it). */
  onCreated?: (record: { id: string; name: string }) => void;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const open = openProp ?? innerOpen;
  const setOpen = (v: boolean) => (openProp === undefined ? setInnerOpen(v) : onOpenChange?.(v));
  const [saving, setSaving] = useState(false);
  const { report, reportError, dialog } = useProblem();

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // This pop-up can be opened from inside another form (the "+ Add new" in a dropdown): saving here must not submit that form too.
    e.stopPropagation();
    const data = new FormData(e.currentTarget);
    const panProblem = optionalPanError(data.get("panNumber"), "PAN / VAT number");
    if (panProblem) return report(panProblem, '[name="panNumber"]');
    setSaving(true);
    try {
      const result = await action(data);
      setOpen(false);
      if (onCreated && result && typeof result === "object" && "id" in result && "name" in result) onCreated(result as { id: string; name: string });
    } catch (err) {
      reportError(err, FIELD_RULES, '[name="name"]');
    } finally {
      setSaving(false);
    }
  }
  const [drCr, setDrCr] = useState<"DR" | "CR">(initial && initial.openingBalance < 0 ? "DR" : "CR");

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <>
      {trigger?.(() => setOpen(true))}

      {/* Drawn on the page itself, never where it was opened from: a form can't sit inside another form (the browser then sends the page and reloads it). */}
      {open &&
        createPortal(
        <div className="fixed inset-0 z-[60] flex items-center justify-center">
          <div className="absolute inset-0 bg-[var(--bg-overlay)]" onClick={() => setOpen(false)} />

          <div className="relative w-full max-w-sm rounded-[var(--radius-modal)] border border-line bg-surface p-5 shadow-[var(--shadow-modal)] space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-gray-900">{title}</h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close"
                className="text-gray-400 hover:text-gray-600"
              >
                ✕
              </button>
            </div>

            <form onSubmit={submit} className="space-y-3">
              {supplierId && <input type="hidden" name="supplierId" value={supplierId} />}

              <div>
                <label className="block text-xs text-gray-500 mb-1">Name</label>
                <input
                  name="name"
                  required
                  autoFocus
                  defaultValue={initial?.name}
                  className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">PAN / VAT number (optional)</label>
                <input
                  name="panNumber"
                  inputMode="numeric"
                  maxLength={9}
                  pattern="[0-9]{9}"
                  title="Exactly 9 digits"
                  placeholder="9 digits, if known"
                  defaultValue={initial?.panNumber}
                  className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Business type</label>
                <select name="businessType" defaultValue={initial?.businessType ?? ""} className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full">
                  <option value="">Not set</option>
                  {PAYEE_TYPES.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-gray-400">Decides the TDS rate on what you pay them, where the rate depends on who is paid.</p>
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Contact number</label>
                <input
                  name="phone"
                  defaultValue={initial?.phone}
                  className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Address</label>
                <input
                  name="details"
                  defaultValue={initial?.details}
                  className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Opening balance</label>
                <div className="flex gap-2">
                  <AmountInput bare
                    name="openingBalance"
                    type="number"
                    step="0.01"
                    min="0"
                    defaultValue={initial ? Math.abs(initial.openingBalance) || undefined : undefined}
                    className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 flex-1"
                  />
                  <input type="hidden" name="openingBalanceType" value={drCr} readOnly />
                  <div className="flex rounded border border-gray-300 overflow-hidden text-sm shrink-0">
                    <button
                      type="button"
                      onClick={() => setDrCr("DR")}
                      className={`px-3 ${drCr === "DR" ? "bg-[var(--color-primary)] text-white" : "bg-white text-gray-600"}`}
                    >
                      DR
                    </button>
                    <button
                      type="button"
                      onClick={() => setDrCr("CR")}
                      className={`px-3 ${drCr === "CR" ? "bg-[var(--color-primary)] text-white" : "bg-white text-gray-600"}`}
                    >
                      CR
                    </button>
                  </div>
                </div>
              </div>

              {dialog}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded px-4 py-1.5 text-sm text-gray-600 hover:bg-gray-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50"
                >
                  {saving ? "Saving..." : "Save"}
                </button>
              </div>
            </form>
          </div>
        </div>,
          document.body,
        )}
    </>
  );
}
