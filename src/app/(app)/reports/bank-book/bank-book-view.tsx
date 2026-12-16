"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ReportFilter } from "@/components/calendar/report-filter";
import { D } from "@/components/calendar/date-text";
import type { DateRange } from "@/lib/calendar";
import { EntryPopup } from "@/components/ledger/entry-popup";
import { ReversalTags, ReversedToggle } from "@/components/ledger/reversal-ui";
import { ShowMoreRow, useLedgerLines, type LedgerPage } from "../use-ledger-lines";

type Account = { id: string; code: string; name: string };
type Line = {
  entryId: string;
  isReversed: boolean;
  reversalOfId: string | null;
  entryDate: string;
  referenceNumber: string | null;
  memo: string | null;
  description: string | null;
  debit: number;
  credit: number;
  runningBalance: number;
};

const fmt = (n: number) => n.toFixed(2);
const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function BankBookView({
  accounts,
  accountId,
  from,
  to,
  fiscal,
  ledger,
}: {
  accounts: Account[];
  accountId: string | null;
  from: string;
  to: string;
  fiscal: DateRange | null;
  ledger: ({ accountLabel: string; openingBalance: number } & LedgerPage<Line>) | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [openEntry, setOpenEntry] = useState<string | null>(null);
  // Reversed (voided or edited) entries are hidden unless asked for; the balance is worked out again without them.
  const { page: shown, showReversed, setShowReversed, waiting, busy, showMore, allLines, dialog } = useLedgerLines<Line>(ledger, { book: "bank", accountId, from, to });

  function pickAccount(id: string) {
    const next = new URLSearchParams(params.toString());
    if (id) next.set("account", id);
    else next.delete("account");
    next.set("from", from);
    next.set("to", to);
    router.push(`${pathname}?${next.toString()}`);
  }

  async function exportCsv() {
    const all = await allLines();
    if (!ledger || !all) return;
    const header = ["Date", "Reference", "Description", "Debit", "Credit", "Balance"];
    const rows = all.map((l) => [l.entryDate, l.referenceNumber ?? "", l.description ?? l.memo ?? "", l.debit ? fmt(l.debit) : "", l.credit ? fmt(l.credit) : "", fmt(l.runningBalance)]);
    const csv = [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `bank-book-${from}_${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }


  return (
    <div className="space-y-4">
      <ReportFilter from={from} to={to} fiscal={fiscal}>
        <div>
          <label className="block text-xs text-gray-500 mb-1">Bank account</label>
          <select value={accountId ?? ""} onChange={(e) => pickAccount(e.target.value)} className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 min-w-56">
            <option value="">Select a bank account…</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} — {a.name}
              </option>
            ))}
          </select>
        </div>
      </ReportFilter>

      {!ledger && <p className="text-sm text-gray-500">Choose a bank account to see its book.</p>}

      {ledger && (
        <>
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-medium text-gray-900">
              {ledger.accountLabel} <span className="text-sm text-gray-500"><D value={from} /> – <D value={to} /></span>
            </h2>
            <div className="flex items-center gap-4">
              <ReversedToggle checked={showReversed} onChange={setShowReversed} hiddenPairs={shown?.reversedPairs ?? 0} />
              <button type="button" onClick={exportCsv} disabled={busy !== null || waiting} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-line-strong bg-surface px-3 py-[5px] text-[13px] font-medium text-ink transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-50">
                {busy === "export" ? "Exporting..." : "Export CSV"}
              </button>
            </div>
          </div>
          <table aria-busy={waiting} className={`border-collapse text-[13px] w-full ${waiting ? "opacity-60" : ""}`}>
            <thead className="text-left text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
              <tr>
                <th className="px-2.5 py-1.5 font-medium">Date</th>
                <th className="px-2.5 py-1.5 font-medium">Reference</th>
                <th className="px-2.5 py-1.5 font-medium">Description</th>
                <th className="px-2.5 py-1.5 font-medium text-right">Debit</th>
                <th className="px-2.5 py-1.5 font-medium text-right">Credit</th>
                <th className="px-2.5 py-1.5 font-medium text-right">Balance</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-gray-100 bg-gray-50/50">
                <td className="px-2.5 py-1.5 text-gray-500" colSpan={5}>Opening balance</td>
                <td className="px-2.5 py-1.5 text-right">{fmt(ledger.openingBalance)}</td>
              </tr>
              {(shown?.lines ?? []).map((l, i) => (
                <tr
                  key={i}
                  tabIndex={0}
                  role="button"
                  title="Click to see this transaction"
                  onClick={() => setOpenEntry(l.entryId)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setOpenEntry(l.entryId);
                    }
                  }}
                  className={`cursor-pointer border-t border-gray-100 hover:bg-[var(--surface-muted-bg)] focus:bg-[var(--surface-muted-bg)] focus:outline-none ${l.isReversed || l.reversalOfId ? "text-gray-400" : ""}`}
                >
                  <td className="px-2.5 py-1.5 whitespace-nowrap">
                    <D value={l.entryDate} />
                  </td>
                  <td className="px-2.5 py-1.5 font-mono text-xs">{l.referenceNumber ?? ""}</td>
                  <td className="px-2.5 py-1.5">
                    {l.description ?? l.memo ?? ""}
                    <ReversalTags isReversed={l.isReversed} isReversal={Boolean(l.reversalOfId)} />
                  </td>
                  <td className="px-2.5 py-1.5 text-right">{l.debit ? fmt(l.debit) : ""}</td>
                  <td className="px-2.5 py-1.5 text-right">{l.credit ? fmt(l.credit) : ""}</td>
                  <td className="px-2.5 py-1.5 text-right">{fmt(l.runningBalance)}</td>
                </tr>
              ))}
              {(shown?.lines.length ?? 0) === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-gray-400">
                    No transactions in this period
                  </td>
                </tr>
              )}
              <ShowMoreRow shown={shown?.lines.length ?? 0} count={shown?.count ?? 0} colSpan={6} loading={busy === "more"} onMore={showMore} />
              <tr className="border-t-2 border-gray-300 font-medium">
                <td className="px-2.5 py-1.5" colSpan={3}>Totals</td>
                <td className="px-2.5 py-1.5 text-right">{fmt(shown?.totalDebit ?? 0)}</td>
                <td className="px-2.5 py-1.5 text-right">{fmt(shown?.totalCredit ?? 0)}</td>
                <td className="px-2.5 py-1.5 text-right">{fmt(shown?.closingBalance ?? ledger.openingBalance)}</td>
              </tr>
            </tbody>
          </table>
          {openEntry && <EntryPopup entryId={openEntry} scope="bank" onClose={() => setOpenEntry(null)} />}
        </>
      )}
      {dialog}
    </div>
  );
}
