"use client";

import { SearchSelect } from "@/components/ui/search-select";
import { useConfirmYear } from "@/components/fiscal-years-provider";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createManualJournalEntry } from "./actions";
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

export function JournalEntryForm({ accounts, nextVoucher, onPosted }: { accounts: Account[]; nextVoucher: string; /** Called once the "recorded" message is closed. */ onPosted?: (entry: { id: string; date: string }) => void }) {
  const router = useRouter();
  const [entryDate, setEntryDate] = useState(todayIso());
  const [description, setDescription] = useState("");
  const [rows, setRows] = useState([{ ...EMPTY_ROW }, { ...EMPTY_ROW }]);
  const confirmYear = useConfirmYear();
  const [busy, setBusy] = useState(false);
  const ask = useConfirm();
  // The Project column appears only when the organization uses projects. A line can carry one only if it is an income or expense line.
  const projectChoices = useProjectChoices();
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
    const costs = showProjects
      ? rows.flatMap((r) => (r.projectId && accounts.find((a) => a.id === r.accountId)?.category === "expense" ? [{ projectId: r.projectId, accountId: r.accountId, amount: Math.round(((parseFloat(r.debitAmount) || 0) - (parseFloat(r.creditAmount) || 0)) * 100) / 100 }] : []))
      : [];
    const warnings = costs.length > 0 ? await checkProjectBudget({ items: costs }).catch(() => []) : [];
    if (warnings.length > 0 && !(await ask(`${warnings.join(" ")} Post anyway?`, { confirmLabel: "Post anyway" }))) return;
    if (!(await confirmYear(entryDate))) return;
    setBusy(true);
    try {
      const result = await createManualJournalEntry({
        entryDate,
        description,
        lines: rows.map((r) => ({ accountId: r.accountId, debitAmount: parseFloat(r.debitAmount) || 0, creditAmount: parseFloat(r.creditAmount) || 0, projectId: showProjects && takesProject(r.accountId) ? r.projectId || null : null })),
      });
      if (!result.ok) return report(result.error, SERVER_RULES.find(([re]) => re.test(result.error))?.[1] ?? '[data-field="description"]');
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
          <input readOnly value={nextVoucher} title="Generated automatically when the entry is posted" className="w-32 rounded border border-gray-200 bg-gray-50 px-2 py-1.5 text-sm text-gray-600" />
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">Entry date</label>
          <DatePicker id="je-date" value={entryDate} onChange={setEntryDate} required className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3" />
        </div>
        <div className="flex-1 min-w-[200px]">
          <label className="block text-xs text-gray-500 mb-1">Description</label>
          <input data-field="description" value={description} onChange={(e) => setDescription(e.target.value)} className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full" />
        </div>
      </div>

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
                <AmountInput bare aria-label={`Line ${i + 1} debit`} data-field={`debit${i}`} type="number" step="0.01" min="0" value={row.debitAmount} onChange={(e) => updateRow(i, "debitAmount", e.target.value)} className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full min-w-24" />
              </td>
              <td className="py-1 pr-2">
                <AmountInput bare aria-label={`Line ${i + 1} credit`} type="number" step="0.01" min="0" value={row.creditAmount} onChange={(e) => updateRow(i, "creditAmount", e.target.value)} className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full min-w-24" />
              </td>
              {showProjects && (
                <td className="py-1 pl-2">
                  <select
                    aria-label={`Line ${i + 1} project`}
                    value={takesProject(row.accountId) ? row.projectId : ""}
                    disabled={!takesProject(row.accountId)}
                    title={takesProject(row.accountId) ? undefined : "Only income and expense lines can belong to a project"}
                    onChange={(e) => updateRow(i, "projectId", e.target.value)}
                    className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
                  >
                    <option value="">No project</option>
                    {projectChoices?.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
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

      <button type="button" onClick={post} disabled={!balanced || busy} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50">
        {busy ? "Posting..." : "Post entry"}
      </button>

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
