"use client";

import { useState } from "react";
import { ReportFilter } from "@/components/calendar/report-filter";
import { D } from "@/components/calendar/date-text";
import { EntryPopup } from "@/components/ledger/entry-popup";
import { ReversalTags, ReversedToggle } from "@/components/ledger/reversal-ui";
import { ShowMoreRow, useLedgerLines, type LedgerPage } from "../use-ledger-lines";
import type { DateRange } from "@/lib/calendar";
import type { CashBookLine } from "@/lib/ledger/reports";

const fmt = (n: number) => n.toFixed(2);
const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function CashBookView({
  accountLabels,
  openingBalance,
  first,
  from,
  to,
  fiscal,
}: {
  accountLabels: string[];
  openingBalance: number;
  /** The first page of lines, and what the whole period adds up to. */
  first: LedgerPage<CashBookLine>;
  from: string;
  to: string;
  fiscal: DateRange | null;
}) {
  const showAccountColumn = accountLabels.length > 1;
  const [openEntry, setOpenEntry] = useState<string | null>(null);
  // Reversed (voided or edited) entries are hidden unless asked for; the balance is worked out again without them.
  const { page, showReversed, setShowReversed, waiting, busy, showMore, allLines, dialog } = useLedgerLines<CashBookLine>(first, { book: "cash", accountId: null, from, to });
  const shown = page ?? first;

  async function exportCsv() {
    const all = await allLines();
    if (!all) return;
    const header = ["Date", "Reference", "Description", ...(showAccountColumn ? ["Account"] : []), "Debit", "Credit", "Balance"];
    const rows = all.map((l) => [
      l.entryDate,
      l.referenceNumber ?? "",
      l.description ?? l.memo ?? "",
      ...(showAccountColumn ? [`${l.accountCode} — ${l.accountName}`] : []),
      l.debit ? fmt(l.debit) : "",
      l.credit ? fmt(l.credit) : "",
      fmt(l.runningBalance),
    ]);
    const csv = [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `cash-book-${from}_${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      <ReportFilter from={from} to={to} fiscal={fiscal} />

      <div className="flex items-center justify-between">
        <p className="text-sm text-gray-500">
          {accountLabels.join(", ") || "No cash account found"} · <D value={from} /> – <D value={to} />
        </p>
        <div className="flex items-center gap-4">
          <ReversedToggle checked={showReversed} onChange={setShowReversed} hiddenPairs={shown.reversedPairs} />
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
            {showAccountColumn && <th className="px-2.5 py-1.5 font-medium">Account</th>}
            <th className="px-2.5 py-1.5 font-medium text-right">Debit</th>
            <th className="px-2.5 py-1.5 font-medium text-right">Credit</th>
            <th className="px-2.5 py-1.5 font-medium text-right">Balance</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-gray-100 bg-gray-50/50">
            <td className="px-2.5 py-1.5 text-gray-500" colSpan={showAccountColumn ? 6 : 5}>Opening balance</td>
            <td className="px-2.5 py-1.5 text-right">{fmt(openingBalance)}</td>
          </tr>
          {shown.lines.map((l, i) => (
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
              {showAccountColumn && <td className="px-2.5 py-1.5 whitespace-nowrap">{l.accountCode} — {l.accountName}</td>}
              <td className="px-2.5 py-1.5 text-right">{l.debit ? fmt(l.debit) : ""}</td>
              <td className="px-2.5 py-1.5 text-right">{l.credit ? fmt(l.credit) : ""}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(l.runningBalance)}</td>
            </tr>
          ))}
          {shown.lines.length === 0 && (
            <tr>
              <td colSpan={showAccountColumn ? 7 : 6} className="px-4 py-6 text-center text-gray-400">
                No cash transactions in this period
              </td>
            </tr>
          )}
          <ShowMoreRow shown={shown.lines.length} count={shown.count} colSpan={showAccountColumn ? 7 : 6} loading={busy === "more"} onMore={showMore} />
          <tr className="border-t-2 border-gray-300 font-medium">
            <td className="px-2.5 py-1.5" colSpan={showAccountColumn ? 4 : 3}>Totals</td>
            <td className="px-2.5 py-1.5 text-right">{fmt(shown.totalDebit)}</td>
            <td className="px-2.5 py-1.5 text-right">{fmt(shown.totalCredit)}</td>
            <td className="px-2.5 py-1.5 text-right">{fmt(shown.closingBalance)}</td>
          </tr>
        </tbody>
      </table>
      {openEntry && <EntryPopup entryId={openEntry} scope="bank" onClose={() => setOpenEntry(null)} />}
      {dialog}
    </div>
  );
}
