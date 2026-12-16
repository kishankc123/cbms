"use client";

import { useConfirmYear } from "@/components/fiscal-years-provider";
import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createInterTransfer, updateInterTransfer, getSourceBalance } from "./actions";
import { PaymentModeSelect } from "@/components/payment-mode-select";

import { DatePicker } from "@/components/calendar/date-picker";
import { todayIso } from "@/lib/calendar";
import { D } from "@/components/calendar/date-text";
import { AmountInput } from "@/components/ui/amount-input";
type Option = { id: string; label: string; kind: "Cash" | "Bank" };
export type TransferInitial = {
  id: string;
  transferNumber: string;
  transferDate: string;
  fromAccountId: string;
  toAccountId: string;
  fromModeId: string | null;
  toModeId: string | null;
  amount: number;
  reference: string | null;
  description: string | null;
  attachmentUrl: string | null;
};

const today = () => todayIso();
const fmt = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inputCls = "w-full rounded border border-gray-300 bg-white px-2 py-1.5 text-sm focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]";
const errCls = "w-full rounded border border-red-400 bg-white px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-red-400";

export function TransferForm({ options, initial }: { options: Option[]; initial?: TransferInitial }) {
  const router = useRouter();
  const [transferDate, setTransferDate] = useState(initial?.transferDate ?? today());
  const [fromAccountId, setFromAccountId] = useState(initial?.fromAccountId ?? "");
  const [toAccountId, setToAccountId] = useState(initial?.toAccountId ?? "");
  // The payment mode each side moves through, chosen together with its account.
  const [fromModeId, setFromModeId] = useState(initial?.fromModeId ?? "");
  const [toModeId, setToModeId] = useState(initial?.toModeId ?? "");
  const [amount, setAmount] = useState(initial ? String(initial.amount) : "");
  const [reference, setReference] = useState(initial?.reference ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [attachmentUrl, setAttachmentUrl] = useState(initial?.attachmentUrl ?? "");

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ balanceWarning: string | null } | null>(null);
  const confirmYear = useConfirmYear();
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<{ id: string; transferNumber: string } | null>(null);
  const submitting = useRef(false);

  const labelOf = (id: string) => options.find((o) => o.id === id)?.label ?? "";
  const amountNum = parseFloat(amount) || 0;

  async function handleSave() {
    const e: Record<string, string> = {};
    if (!transferDate) e.transferDate = "Please enter the transfer date.";
    if (!fromAccountId) e.fromAccountId = "Please select the From Account.";
    if (!toAccountId) e.toAccountId = "Please select the To Account.";
    if (fromAccountId && fromAccountId === toAccountId) e.toAccountId = "From Account and To Account cannot be the same.";
    if (!(amountNum > 0)) e.amount = "Amount must be greater than zero.";
    setErrors(e);
    setServerError(null);
    if (Object.keys(e).length > 0) return;
    if (!(await confirmYear(transferDate))) return;

    let balanceWarning: string | null = null;
    try {
      let available = await getSourceBalance(fromAccountId);
      // When editing, the transfer's own credit is already in the balance.
      if (initial && initial.fromAccountId === fromAccountId) available += initial.amount;
      if (available < amountNum) {
        balanceWarning = `${labelOf(fromAccountId)} has an available balance of ${fmt(available)}, which is less than this transfer. It will go negative if you continue.`;
      }
    } catch {
      /* balance check is advisory only */
    }
    setConfirming({ balanceWarning });
  }

  async function handleConfirm() {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setServerError(null);
    try {
      const payload = { transferDate, fromAccountId, toAccountId, fromModeId: fromModeId || null, toModeId: toModeId || null, amount: amountNum, reference, description, attachmentUrl };
      if (initial) {
        await updateInterTransfer(initial.id, payload);
        router.push(`/payments/inter-transfer/${initial.id}`);
        router.refresh();
        return;
      }
      const result = await createInterTransfer(payload);
      setConfirming(null);
      setDone(result);
    } catch (err) {
      setConfirming(null);
      setServerError(err instanceof Error ? err.message : "Failed to save transfer");
      submitting.current = false;
    } finally {
      setSaving(false);
    }
  }

  if (done) {
    return (
      <div className="max-w-xl rounded-lg border border-green-200 bg-white p-6 space-y-4">
        <p className="text-base font-semibold text-green-700">Transfer recorded successfully.</p>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
          <span className="text-gray-500">Transfer No.</span><span>{done.transferNumber}</span>
          <span className="text-gray-500">Amount</span><span>{fmt(amountNum)}</span>
          <span className="text-gray-500">From</span><span>{labelOf(fromAccountId)}</span>
          <span className="text-gray-500">To</span><span>{labelOf(toAccountId)}</span>
        </div>
        <div className="flex gap-2">
          <Link href={`/payments/inter-transfer/${done.id}`} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-line-strong bg-surface px-3 py-[5px] text-[13px] font-medium text-ink transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-50">
            View Transfer
          </Link>
          {/* A full page load on purpose: it clears every field of the form for the next transfer. */}
          <button type="button" onClick={() => window.location.assign("/payments/inter-transfer/new")} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50">
            New Transfer
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-4">
      <div className="rounded-lg border border-gray-200 bg-white p-5 space-y-5">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Transfer No.</label>
            <input value={initial?.transferNumber ?? "Auto-generated on save"} disabled className="w-full rounded bg-gray-50 px-2 py-1.5 text-sm text-gray-500" />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Transfer Date</label>
            <DatePicker value={transferDate} onChange={(v) => setTransferDate(v)} className={errors.transferDate ? errCls : inputCls} />
            {errors.transferDate && <p className="mt-1 text-xs text-red-600">{errors.transferDate}</p>}
          </div>
        </div>

        <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-[1fr_auto_1fr]">
          <div>
            <label className="block text-xs text-gray-500 mb-1">From mode and account</label>
            <PaymentModeSelect
              value={{ modeId: fromModeId, accountId: fromAccountId }}
              onChange={(v) => {
                setFromModeId(v.modeId);
                setFromAccountId(v.accountId);
              }}
              className={errors.fromAccountId ? errCls : inputCls}
            />
            {errors.fromAccountId && <p className="mt-1 text-xs text-red-600">{errors.fromAccountId}</p>}
          </div>
          <div className="hidden sm:flex h-full items-end pb-1.5 text-xl text-gray-400">→</div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">To mode and account</label>
            <PaymentModeSelect
              value={{ modeId: toModeId, accountId: toAccountId }}
              onChange={(v) => {
                setToModeId(v.modeId);
                setToAccountId(v.accountId);
              }}
              className={errors.toAccountId ? errCls : inputCls}
            />
            {errors.toAccountId && <p className="mt-1 text-xs text-red-600">{errors.toAccountId}</p>}
          </div>
        </div>

        <div className="max-w-xs">
          <label className="block text-xs text-gray-500 mb-1">Amount</label>
          <AmountInput bare type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className={`${errors.amount ? errCls : inputCls} text-lg font-semibold`} />
          {errors.amount && <p className="mt-1 text-xs text-red-600">{errors.amount}</p>}
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Reference (optional)</label>
            <input value={reference} onChange={(e) => setReference(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1">Attachment (optional)</label>
            <input value={attachmentUrl} onChange={(e) => setAttachmentUrl(e.target.value)} placeholder="Paste a link or filename" className={inputCls} />
          </div>
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">Description (optional)</label>
          <input value={description} onChange={(e) => setDescription(e.target.value)} className={inputCls} />
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button type="button" onClick={handleSave} disabled={saving} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50">
          {initial ? "Save Changes" : "Save Transfer"}
        </button>
        <Link href={initial ? `/payments/inter-transfer/${initial.id}` : "/payments/inter-transfer"} className="text-sm text-gray-500 hover:text-gray-700">
          Cancel
        </Link>
        {serverError && <span className="text-sm text-red-600">{serverError}</span>}
      </div>

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-[var(--bg-overlay)]" onClick={() => !saving && setConfirming(null)} />
          <div className="relative w-full max-w-md rounded-[var(--radius-modal)] border border-line bg-surface p-5 shadow-[var(--shadow-modal)] space-y-4">
            <h3 className="text-base font-semibold text-gray-900">Confirm Transfer</h3>
            <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <span className="text-gray-500">From Account</span><span>{labelOf(fromAccountId)}</span>
              <span className="text-gray-500">To Account</span><span>{labelOf(toAccountId)}</span>
              <span className="text-gray-500">Amount</span><span className="font-semibold">{fmt(amountNum)}</span>
              <span className="text-gray-500">Date</span><span><D value={transferDate} /></span>
              <span className="text-gray-500">Reference</span><span>{reference || "—"}</span>
            </div>
            {confirming.balanceWarning && (
              <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{confirming.balanceWarning}</p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirming(null)} disabled={saving} className="rounded px-4 py-1.5 text-sm text-gray-600 hover:bg-gray-100 disabled:opacity-50">
                Cancel
              </button>
              <button type="button" onClick={handleConfirm} disabled={saving} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50">
                {saving ? "Posting..." : "Confirm Transfer"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
