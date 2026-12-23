"use client";

import { SearchSelect } from "@/components/ui/search-select";
import { useConfirmYear } from "@/components/fiscal-years-provider";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createManualJournalEntry, reconciledAccountsAction, updateManualJournalEntry } from "./actions";
import type { JournalRow } from "@/lib/ledger/journal-list";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { checkProjectBudget } from "@/app/(app)/projects/actions";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useProblem, type FieldRules } from "@/components/problem-dialog";
import { DatePicker } from "@/components/calendar/date-picker";
import { useProjectChoices } from "@/components/project-select";
import { todayIso } from "@/lib/calendar";

import { controlClass } from "@/components/ui/field";
import { AmountInput } from "@/components/ui/amount-input";
type Account = { id: string; code: string; name: string; category?: string; group: string | null };

const EMPTY_ROW = { accountId: "", debitAmount: "", creditAmount: "", projectId: "" };
const cents = (n: number) => Math.round(n * 100);

// Which field a message from the server is about, so the cursor can be put there after the message is read.
const SERVER_RULES: FieldRules = [
  [/period|entry date|date/i, "#je-date"],
  [/account/i, '[data-field="acct0"]'],
  [/debit|credit|balance|amount/i, '[data-field="debit0"]'],
];

export function JournalEntryForm({ accounts, nextVoucher, editing, onCancel, onPosted }: { accounts: Account[]; nextVoucher: string; /** The entry being changed; left out, a new one is made. */ editing?: JournalRow; onCancel?: () => void; /** Called once the "recorded" message is closed. */ onPosted?: (entry: { id: string; date: string }) => void }) {
  const router = useRouter();
  const [entryDate, setEntryDate] = useState(editing?.date ?? todayIso());
  const [description, setDescription] = useState(editing?.narration ?? "");
  const [rows, setRows] = useState(() => editing?.lines.map((l) => ({ accountId: l.accountId, debitAmount: l.debit ? String(l.debit) : "", creditAmount: l.credit ? String(l.credit) : "", projectId: l.projectId ?? "" })) ?? [{ ...EMPTY_ROW }, { ...EMPTY_ROW }]);
  const toast = useToast();
  // On a reconciled entry the reconciled account's lines and the date are fixed; the rest can change.
  const [fixed, setFixed] = useState<string[]>([]);
  const editingId = editing?.id;
  useEffect(() => {
    if (!editingId) return;
    let live = true;
    // If this can't be read, nothing is locked here; saving still checks it.
    reconciledAccountsAction(editingId).then((ids) => live && setFixed(ids), () => {});
    return () => {
      live = false;
    };
  }, [editingId]);
  const isFixed = (i: number) => fixed.includes(editing?.lines[i]?.accountId ?? "");
  const fixedNames = accounts.filter((a) => fixed.includes(a.id)).map((a) => a.name).join(" and ");
  const confirmYear = useConfirmYear();
  const [busy, setBusy] = useState(false);
  const ask = useConfirm();
  // The Project column appears only when the organization uses projects. A line can carry one only if it is an income or expense line.
  const projectChoices = useProjectChoices(editing?.lines.flatMap((l) => l.projectId ?? []));
  const showProjects = Boolean(projectChoices && projectChoices.length > 0);
  const takesProject = (accountId: string) => ["income", "expense"].includes(accounts.find((a) => a.id === accountId)?.category ?? "");
  // Problems are shown in a dialog that says why; closing it puts the cursor in the field that needs attention.
  const { reportError, report, dialog } = useProblem();
  const [recorded, setRecorded] = useState<{ voucher: string; id: string; date: string } | null>(null);
  const closeRecorded = () => {
    const done = recorded;
    setRecorded(null);
    if (done) onPosted?.({ id: done.id, date: done.date });
  };

  const totalDebit = rows.reduce((s, r) => s + (parseFloat(r.debitAmount) || 0), 0);
  const totalCredit = rows.reduce((s, r) => s + (parseFloat(r.creditAmount) || 0), 0);
  const balanced = cents(totalDebit) === cents(totalCredit) && totalDebit > 0;

  function updateRow(i: number, field: keyof typeof EMPTY_ROW, value: string) {
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, [field]: value } : r)));
  }

  async function post() {
    // A cost that would take a project past its budget is asked about first (it never blocks).
    const typed = showProjects
      ? rows.flatMap((r) => (r.projectId && accounts.find((a) => a.id === r.accountId)?.category === "expense" ? [{ projectId: r.projectId, accountId: r.accountId, amount: Math.round(((parseFloat(r.debitAmount) || 0) - (parseFloat(r.creditAmount) || 0)) * 100) / 100 }] : []))
      : [];
    // What an edited entry already put on a project is not counted again.
    const already = typed.length > 0 ? (editing?.lines ?? []).flatMap((l) => (l.projectId ? [{ projectId: l.projectId, accountId: l.accountId, amount: l.credit - l.debit }] : [])) : [];
    const net = new Map<string, (typeof typed)[number]>();
    for (const c of [...typed, ...already]) {
      const key = `${c.projectId}|${c.accountId}`;
      net.set(key, { ...c, amount: Math.round(((net.get(key)?.amount ?? 0) + c.amount) * 100) / 100 });
    }
    const costs = editing ? [...net.values()].filter((c) => c.amount > 0) : typed;
    const warnings = costs.length > 0 ? await checkProjectBudget({ items: costs }).catch(() => []) : [];
    if (warnings.length > 0 && !(await ask(`${warnings.join(" ")} ${editing ? "Save" : "Post"} anyway?`, { confirmLabel: editing ? "Save anyway" : "Post anyway" }))) return;
    if (entryDate !== editing?.date && !(await confirmYear(entryDate))) return;
    setBusy(true);
    try {
      const input = {
        entryDate,
        description,
        lines: rows.map((r) => ({ accountId: r.accountId, debitAmount: parseFloat(r.debitAmount) || 0, creditAmount: parseFloat(r.creditAmount) || 0, projectId: (showProjects || editing) && takesProject(r.accountId) ? r.projectId || null : null })),
      };
      const result = editing ? await updateManualJournalEntry(editing.id, input) : await createManualJournalEntry(input);
      if (!result.ok) return report(result.error, SERVER_RULES.find(([re]) => re.test(result.error))?.[1] ?? '[data-field="description"]');
      if (editing) {
        toast.success(`Voucher ${result.voucherNumber} updated.`);
        onPosted?.({ id: result.entryId, date: result.entryDate });
        router.refresh();
        return;
      }
      setRecorded({ voucher: result.voucherNumber, id: result.entryId, date: result.entryDate });
      // Ready for the next entry.
      setDescription("");
      setRows([{ ...EMPTY_ROW }, { ...EMPTY_ROW }]);
      router.refresh();
    } catch (e) {
      reportError(e, SERVER_RULES, '[data-field="description"]');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap gap-3">
        <div>
          <label className="block text-xs text-gray-500 mb-1">Voucher no.</label>
          <input readOnly value={editing?.voucher ?? nextVoucher} title={editing ? "An entry keeps its voucher number when it is edited" : "Generated automatically when the entry is posted"} className="w-32 rounded border border-gray-200 bg-gray-50 px-2 py-1.5 text-sm text-gray-600" />
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">Entry date</label>
          <DatePicker id="je-date" disabled={fixed.length > 0} value={entryDate} onChange={setEntryDate} required className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3" />
        </div>
        <div className="flex-1 min-w-[200px]">
          <label className="block text-xs text-gray-500 mb-1">Description</label>
          <input data-field="description" value={description} onChange={(e) => setDescription(e.target.value)} className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full" />
        </div>
      </div>

      {fixed.length > 0 && (
        <p className="rounded-md border border-[var(--warning-border)] bg-[var(--warning-bg)] px-3 py-2 text-[13px] text-[var(--warning-text)]">
          {fixedNames} {fixed.length > 1 ? "have" : "has"} been reconciled, so {fixed.length > 1 ? "their lines" : "that line"} and the date can&apos;t change. You can change the other accounts and the description.
        </p>
      )}

      <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
          <tr>
            <th className="pb-1 font-medium">Account</th>
            <th className="pb-1 font-medium w-32">Debit</th>
            <th className="pb-1 font-medium w-32">Credit</th>
            {showProjects && <th className="pb-1 pl-2 font-medium w-44">Project</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              <td className="py-1 pr-2">
                <SearchSelect
                  aria-label={`Line ${i + 1} account`}
                  data-field={`acct${i}`}
                  disabled={isFixed(i)}
                  value={row.accountId}
                  options={accounts}
                  placeholder="Type a name or code"
                  className={`${controlClass} w-full min-w-48`}
                  onChange={(id) => {
                    updateRow(i, "accountId", id);
                    // On to the amount.
                    if (id) document.querySelector<HTMLElement>(`[data-field="debit${i}"]`)?.focus();
                  }}
                />
              </td>
              <td className="py-1 pr-2">
                <AmountInput bare aria-label={`Line ${i + 1} debit`} data-field={`debit${i}`} disabled={isFixed(i)} type="number" step="0.01" min="0" value={row.debitAmount} onChange={(e) => updateRow(i, "debitAmount", e.target.value)} className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full min-w-24" />
              </td>
              <td className="py-1 pr-2">
                <AmountInput bare aria-label={`Line ${i + 1} credit`} disabled={isFixed(i)} type="number" step="0.01" min="0" value={row.creditAmount} onChange={(e) => updateRow(i, "creditAmount", e.target.value)} className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full min-w-24" />
              </td>
              {showProjects && (
                <td className="py-1 pl-2">
                  <SearchSelect
                    aria-label={`Line ${i + 1} project`}
                    value={takesProject(row.accountId) ? row.projectId : ""}
                    disabled={!takesProject(row.accountId)}
                    title={takesProject(row.accountId) ? undefined : "Only income and expense lines can belong to a project"}
                    options={projectChoices ?? []}
                    blank="No project"
                    onChange={(id) => updateRow(i, "projectId", id)}
                    className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full min-w-36"
                  />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      </div>

      <div className="flex items-center justify-between">
        <button type="button" onClick={() => setRows((prev) => [...prev, { ...EMPTY_ROW }])} className="text-sm text-gray-600 hover:text-gray-900">
          + Add line
        </button>

        <div className="text-sm">
          <span className="text-gray-500 mr-3">
            Debit {totalDebit.toFixed(2)} / Credit {totalCredit.toFixed(2)}
          </span>
          {!balanced && <span className="text-red-600">Not balanced</span>}
        </div>
      </div>

      {editing && <p className="text-xs text-ink-2">Changing the date, an account, an amount or a project keeps the earlier version in your books, marked reversed.</p>}
      <div className="flex items-center gap-2">
      <button type="button" onClick={post} disabled={!balanced || busy} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50">
        {editing ? (busy ? "Saving..." : "Save changes") : busy ? "Posting..." : "Post entry"}
      </button>
      {editing && (
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      )}
      </div>

      {dialog}

      {recorded && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-[var(--bg-overlay)]" onClick={closeRecorded} />
          <div role="dialog" aria-modal="true" aria-label="Transaction recorded" className="relative w-full max-w-sm rounded-lg bg-white p-6 text-center shadow-lg space-y-3">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-green-100 text-lg text-green-700">✓</div>
            <h2 className="text-base font-semibold text-gray-900">Transaction recorded</h2>
            <p className="text-sm text-gray-500">
              Your journal entry has been posted as voucher <span className="font-medium text-gray-900">{recorded.voucher}</span>.
            </p>
            <button type="button" autoFocus onClick={closeRecorded} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50">
              OK
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
