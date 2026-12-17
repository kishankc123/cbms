"use client";

import { useEffect, useState } from "react";
import {
  getReconciliationWorkspace,
  getSuggestedMatchesForAccount,
  confirmMatch,
  confirmExactMatches,
  unmatch,
  markReconciled,
  previewReconciliation,
  reopenReconciliation,
  listReconciliationHistory,
  type MatchedEntry,
  type StatementLineRow,
  type UnmatchedLedgerRow,
} from "./actions";
import type { MatchCandidate } from "@/lib/banking/matching";
import { UploadStatementModal } from "./upload-statement-modal";
import { StatementImportsModal } from "./statement-imports-modal";
import { ClassifyLedgerModal } from "./classify-ledger-modal";
import { LinePanel } from "./line-panel";
import { confirmChequeMatch, getChequeMatchesForAccount } from "./cheque-actions";
import type { ChequeCandidate } from "@/lib/cheques/reconcile-rules";
import type { AccountOption } from "./account-picker";
import { NewPaymentModal } from "../payments/new-payment-modal";
import { getPaymentFormOptions } from "../payments/actions";
import { COMBINATION_WINDOW_DAYS, findCombination } from "@/lib/banking/combinations";
import { DifferencePanel } from "./difference-panel";
import { FlagDialog, FlagIcon } from "./flag-dialog";

import { todayIso } from "@/lib/calendar";
import { DatePicker } from "@/components/calendar/date-picker";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { StatusPill } from "@/components/ui/status-pill";
import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { useProblem } from "@/components/problem-dialog";
import { D, DT } from "@/components/calendar/date-text";
type BankAccountOption = { id: string; label: string };
type PaymentOptions = Awaited<ReturnType<typeof getPaymentFormOptions>>;
type Workspace = Awaited<ReturnType<typeof getReconciliationWorkspace>>;
type Reconciliation = Awaited<ReturnType<typeof listReconciliationHistory>>[number];

// What each bank line is waiting for: nothing (matched), your OK (an exact or a likely match found), or a transaction to be found or created.
type State = "matched" | "exact" | "likely" | "none";
type Row = { line: StatementLineRow; state: State; entries: MatchedEntry[]; suggestion: MatchCandidate | null; combo: UnmatchedLedgerRow[]; cheque: ChequeCandidate | null };
type Filter = "todo" | "matched" | "flagged" | "all";
const FILTERS: { key: Filter; label: string }[] = [
  { key: "todo", label: "To do" },
  { key: "matched", label: "Matched" },
  { key: "flagged", label: "Flagged" },
  { key: "all", label: "All" },
];

// Green: an exact match (or already matched). Amber: a likely match that needs your OK. Red: nothing found.
// How far a line has got is shown by a bar on the card's left edge; the card itself stays plain, so red means only "nothing found" and never "money out".
const TONE: Record<State, string> = {
  matched: "border-l-[var(--status-success-text)]",
  exact: "border-l-[var(--status-success-text)]",
  likely: "border-l-[var(--status-action-text)]",
  none: "border-l-[var(--status-critical-text)]",
};
const CARD = "rounded-lg border border-l-[3px] border-line bg-surface px-3 py-2 text-sm text-ink";

/** An amount with the way the money went spelled out: IN (into the bank) or OUT, and no minus sign to spot. */
function InOutAmount({ amount }: { amount: number }) {
  const into = amount >= 0;
  return (
    <span className="inline-flex shrink-0 items-center gap-2">
      <StatusPill tone={into ? "success" : "action"}>
        {into ? <ArrowDownLeft aria-hidden className="mr-0.5 h-3 w-3" /> : <ArrowUpRight aria-hidden className="mr-0.5 h-3 w-3" />}
        {into ? "IN" : "OUT"}
      </StatusPill>
      <span className={`tabular-nums font-medium ${into ? "text-[var(--status-success-text)]" : ""}`}>{fmt(Math.abs(amount))}</span>
    </span>
  );
}

const OLD_AFTER_DAYS = 15;
const fmt = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2 });

function differenceText(difference: number, hasStatement: boolean) {
  if (!hasStatement) return "Upload a statement to compare it with your books.";
  if (Math.abs(difference) < 0.005) return "The bank balance matches your books.";
  return difference > 0 ? "The bank balance is higher than your books." : "The bank balance is lower than your books.";
}

export function ReconciliationWorkspace({ bankAccounts, offsetAccounts }: { bankAccounts: BankAccountOption[]; offsetAccounts: AccountOption[] }) {
  const ask = useConfirm();
  const [bankAccountId, setBankAccountId] = useState(bankAccounts[0]?.id ?? "");
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [suggestions, setSuggestions] = useState<Record<string, MatchCandidate>>({});
  // Cheques that have not cleared in the books yet and could be what a bank line is (see Issued and Received Cheques).
  const [chequeMatches, setChequeMatches] = useState<Record<string, ChequeCandidate[]>>({});
  const [history, setHistory] = useState<Reconciliation[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("todo");
  const [showUpload, setShowUpload] = useState(false);
  const [showImports, setShowImports] = useState(false);
  const [findingFor, setFindingFor] = useState<StatementLineRow | null>(null);
  const [recording, setRecording] = useState<{ line: StatementLineRow; options: PaymentOptions } | null>(null);
  const [classifyingLine, setClassifyingLine] = useState<UnmatchedLedgerRow | null>(null);
  const [showDifference, setShowDifference] = useState(false);
  const [flagging, setFlagging] = useState<StatementLineRow | null>(null);
  // Problems are shown in a dialog that says why.
  const { report, dialog } = useProblem();
  const [reconcileEnd, setReconcileEnd] = useState(todayIso());
  const [busy, setBusy] = useState(false);
  const [showReopen, setShowReopen] = useState(false);
  const [reopenReason, setReopenReason] = useState("");

  const today = todayIso();

  async function load() {
    if (!bankAccountId) return;
    setLoading(true);
    try {
      const [ws, sugg, hist, cheques] = await Promise.all([getReconciliationWorkspace(bankAccountId), getSuggestedMatchesForAccount(bankAccountId), listReconciliationHistory(bankAccountId), getChequeMatchesForAccount(bankAccountId)]);
      setWorkspace(ws);
      setSuggestions(sugg);
      setChequeMatches(cheques);
      setHistory(hist);
    } catch (e) {
      report(e instanceof Error ? e.message : "Failed to load", null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bankAccountId]);

  // Runs one change, then reloads the list; a refusal is shown as a plain message.
  async function run(job: () => Promise<unknown>, failure: string) {
    setBusy(true);
    try {
      await job();
      await load();
    } catch (e) {
      report(e instanceof Error ? e.message : failure, null);
    } finally {
      setBusy(false);
    }
  }

  const confirmSuggested = (line: StatementLineRow, c: MatchCandidate) =>
    run(() => confirmMatch({ bankAccountId, statementLineIds: [line.id], journalLineIds: [c.journalLineId], matchType: c.tier, confidence: c.score }), "Failed to confirm the match");

  const confirmCombination = (line: StatementLineRow, entries: UnmatchedLedgerRow[]) =>
    run(() => confirmMatch({ bankAccountId, statementLineIds: [line.id], journalLineIds: entries.map((e) => e.journalLineId), matchType: "suggested" }), "Failed to confirm the match");

  // A bank line that proves a cheque cleared: this records the cheque's payment or receipt, dated the day of the line, and matches it.
  async function confirmCheque(line: StatementLineRow, c: ChequeCandidate) {
    const what = c.kind === "issued" ? `a payment of ${fmt(c.amount)} to ${c.party}` : `a receipt of ${fmt(c.amount)} from ${c.party}`;
    const yes = await ask(`Mark cheque ${c.chequeNumber} as cleared on ${line.transactionDate}? This records ${what} in your books and matches it to this bank line.`, { confirmLabel: "Clear and match" });
    if (!yes) return;
    setFindingFor(null);
    await run(async () => {
      const r = await confirmChequeMatch({ bankAccountId, statementLineId: line.id, kind: c.kind, chequeId: c.chequeId, score: c.score });
      if (!r.ok) throw new Error(r.error);
    }, "The cheque couldn't be matched");
  }

  // The receipt or payment form from Payments, filled in from the bank line, for money from a customer or to a supplier.
  async function recordPayment(line: StatementLineRow) {
    setFindingFor(null);
    try {
      setRecording({ line, options: await getPaymentFormOptions() });
    } catch (e) {
      report(e instanceof Error ? e.message : "The payments form couldn't be opened.", null);
    }
  }

  async function unmatchLine(line: StatementLineRow) {
    if (!line.matchId) return;
    if (!(await ask("Undo this match? The bank line and the book entry go back to the list.", { confirmLabel: "Undo match", danger: true }))) return;
    await run(() => unmatch(line.matchId!), "Failed to undo the match");
  }

  async function okAll(count: number) {
    if (!(await ask(`Confirm all ${count} exact match${count === 1 ? "" : "es"}? Each has the same amount and a matching entry in your books.`, { confirmLabel: "OK all" }))) return;
    setBusy(true);
    try {
      const r = await confirmExactMatches(bankAccountId);
      await load();
      if (r.skipped > 0) report(`${r.confirmed} confirmed. ${r.skipped} couldn't be confirmed (for example, they fall in a period that is already reconciled), so they are still in the list.`, null);
    } catch (e) {
      report(e instanceof Error ? e.message : "Failed to confirm the matches", null);
    } finally {
      setBusy(false);
    }
  }

  // Shows what would be recorded (or why it can't be yet) before anything is saved.
  async function handleMarkReconciled() {
    setBusy(true);
    try {
      const p = await previewReconciliation({ bankAccountId, periodEnd: reconcileEnd });
      if (p.blockers.length > 0) {
        report("This can't be marked reconciled yet: " + p.blockers.join(" "), null);
        return;
      }
      const outstanding = p.unmatchedLedger.length;
      const message = `Mark this account reconciled from ${p.periodStart} to ${p.periodEnd}? Statement balance ${fmt(p.statementBalance)}, ledger balance ${fmt(p.ledgerBalance)}${
        outstanding > 0 ? `, with ${outstanding} explained ledger item(s) not yet on the statement` : ""
      }. Nothing can be posted to this bank account inside the period afterwards unless it is reopened.`;
      if (!(await ask(message, { confirmLabel: "Mark reconciled" }))) return;
      await markReconciled({ bankAccountId, periodEnd: reconcileEnd });
      await load();
    } catch (e) {
      report(e instanceof Error ? e.message : "Failed to mark reconciled", null);
    } finally {
      setBusy(false);
    }
  }

  async function handleReopen(reconciliationId: string) {
    await run(async () => {
      await reopenReconciliation({ reconciliationId, reason: reopenReason });
      setShowReopen(false);
      setReopenReason("");
    }, "Failed to reopen");
  }

  if (!workspace && loading) return <p className="text-sm text-[var(--text-secondary)]">Loading...</p>;
  if (!workspace) return null;

  const latest = history[0];
  const isLocked = latest?.status === "reconciled";
  const lockedThrough = history.filter((h) => h.status === "reconciled").reduce((m, h) => (h.periodEnd > m ? h.periodEnd : m), "");
  const lockedOn = (date: string) => Boolean(lockedThrough) && date <= lockedThrough;
  const hasStatement = workspace.statementLines.length > 0;

  // One bank line can be several payments at once: when no single entry matches, look for entries that add up to it. These are only
  // ever shown as a likely match; nothing is matched until the person says OK.
  const combos: Record<string, UnmatchedLedgerRow[]> = {};
  {
    const taken = new Set(Object.values(suggestions).map((c) => c.journalLineId));
    let pool = workspace.unmatchedLedger.filter((l) => !taken.has(l.journalLineId));
    const window = COMBINATION_WINDOW_DAYS * 86400000;
    for (const line of workspace.statementLines.filter((l) => l.matchStatus === "unmatched" && !suggestions[l.id]).sort((a, b) => a.transactionDate.localeCompare(b.transactionDate))) {
      const near = pool.filter((l) => Math.abs(new Date(l.entryDate).getTime() - new Date(line.transactionDate).getTime()) <= window);
      const ids = findCombination(near.map((l) => ({ id: l.journalLineId, cents: Math.round(l.signedAmount * 100), date: l.entryDate })), Math.round(line.amount * 100), line.transactionDate);
      if (ids) {
        combos[line.id] = near.filter((l) => ids.includes(l.journalLineId));
        pool = pool.filter((l) => !ids.includes(l.journalLineId));
      }
    }
  }
  const rows: Row[] = workspace.statementLines.map((line) => {
    if (line.matchStatus !== "unmatched") return { line, state: "matched", entries: workspace.matches[line.matchId ?? ""] ?? [], suggestion: null, combo: [], cheque: null };
    const suggestion = suggestions[line.id] ?? null;
    const combo = combos[line.id] ?? [];
    // A ledger entry or a combination of entries wins; otherwise a cheque that has not cleared in the books yet.
    const cheque = !suggestion && combo.length === 0 ? (chequeMatches[line.id]?.[0] ?? null) : null;
    return { line, state: suggestion ? (suggestion.tier === "exact" ? "exact" : "likely") : combo.length ? "likely" : cheque ? (cheque.tier === "exact" ? "exact" : "likely") : "none", entries: [], suggestion, combo, cheque };
  });
  const todo = rows.filter((r) => r.state !== "matched");
  const exactCount = todo.filter((r) => r.state === "exact" && !r.cheque && !lockedOn(r.line.transactionDate)).length;
  const flaggedCount = rows.filter((r) => r.line.flagged).length;
  const shown = rows.filter((r) => (filter === "todo" ? r.state !== "matched" : filter === "matched" ? r.state === "matched" : filter === "flagged" ? r.line.flagged : true));
  const unmatchedBank = workspace.statementLines.filter((l) => l.matchStatus === "unmatched");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {bankAccounts.length > 1 ? (
          <div className="flex items-center gap-2">
            <label className="text-sm text-[var(--text-secondary)]">Bank Account:</label>
            <select value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)} className="rounded border border-[var(--card-border)] bg-[var(--card-bg)] px-2 py-1.5 text-sm text-[var(--text-primary)]">
              {bankAccounts.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
        <button type="button" onClick={() => setShowImports(true)} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-line-strong bg-surface px-3 py-[5px] text-[13px] font-medium text-ink transition-colors hover:bg-hover">
          Uploaded statements
        </button>
        <button type="button" onClick={() => setShowUpload(true)} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50">
          Upload Statement
        </button>
        </div>
      </div>

      <div className="grid gap-4 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] p-5 sm:grid-cols-3">
        <div>
          <p className="text-xs text-[var(--text-secondary)]">Balance per bank statement</p>
          <p className="text-xl font-semibold tabular-nums text-[var(--text-primary)]">{fmt(workspace.statementBalance)}</p>
          <p className="text-xs text-[var(--text-secondary)]">{lockedThrough ? <>Reconciled up to <D value={lockedThrough} /></> : "Not reconciled yet"}</p>
        </div>
        <div>
          <p className="text-xs text-[var(--text-secondary)]">Balance per your books</p>
          <p className="text-xl font-semibold tabular-nums text-[var(--text-primary)]">{fmt(workspace.ledgerBalance)}</p>
        </div>
        <div>
          <p className="text-xs text-[var(--text-secondary)]">Difference</p>
          <p className={`text-xl font-semibold tabular-nums ${Math.abs(workspace.difference) < 0.005 ? "text-green-700" : "text-red-600"}`}>{fmt(workspace.difference)}</p>
          <p className="text-xs text-[var(--text-secondary)]">{differenceText(workspace.difference, hasStatement)}</p>
          {hasStatement && Math.abs(workspace.difference) >= 0.005 && (
            <button type="button" onClick={() => setShowDifference(true)} className="mt-1 text-xs text-[var(--accent-text)] hover:underline">
              Why is there a difference?
            </button>
          )}
        </div>
      </div>

      {isLocked && (
        <div className="flex items-center justify-between rounded border border-[var(--status-action-border)] bg-[var(--status-action-bg)] px-4 py-2 text-sm text-[var(--status-action-text)]">
          <span>
            Reconciled through <D value={latest.periodEnd} /> by an admin on <DT value={latest.reconciledAt} dateOnly />.
          </span>
          <button type="button" onClick={() => setShowReopen(true)} className="underline">
            Reopen
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 overflow-x-auto border-b border-line">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`relative inline-flex h-9 items-center whitespace-nowrap border-b-2 px-3 text-[13px] transition-colors ${filter === f.key ? "border-accent font-medium text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
            >
              {f.label}
              {f.key === "todo" && todo.length > 0 ? ` (${todo.length})` : ""}
              {f.key === "flagged" && flaggedCount > 0 ? ` (${flaggedCount})` : ""}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-secondary)]">
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--status-success-text)]" /> Exact match</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--status-action-text)]" /> Likely match, needs your OK</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--status-critical-text)]" /> Nothing found</span>
          {exactCount > 0 && (
            <button type="button" disabled={busy} onClick={() => okAll(exactCount)} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50">
              OK all {exactCount} exact
            </button>
          )}
        </div>
      </div>

      <div className="space-y-2">
        {shown.map((r, i) => {
          const days = Math.floor((new Date(today).getTime() - new Date(r.line.transactionDate).getTime()) / 86400000);
          const locked = lockedOn(r.line.transactionDate);
          const match: MatchedEntry[] =
            r.state === "matched"
              ? r.entries
              : r.suggestion
                ? [{ date: r.suggestion.entryDate, text: r.suggestion.memo || r.suggestion.description || r.suggestion.referenceNumber || "Ledger entry", amount: r.suggestion.signedAmount }]
                : r.cheque
                  ? [{ date: r.cheque.chequeDate, text: `Cheque ${r.cheque.chequeNumber} ${r.cheque.kind === "issued" ? "to" : "from"} ${r.cheque.party}. Not in your books until it is cleared here.`, amount: r.line.amount }]
                  : r.combo.map((l) => ({ date: l.entryDate, text: l.memo || l.description || l.referenceNumber || "Ledger entry", amount: l.signedAmount }));
          return (
            <div key={r.line.id} className="grid grid-cols-[2rem_1fr_1fr] items-stretch gap-2 lg:grid-cols-[2rem_1fr_1fr_11rem]">
              <div className="flex items-center justify-center text-xs text-[var(--text-secondary)]">{i + 1}</div>
              <div className={`${CARD} ${TONE[r.state]}`}>
                <p className="flex items-center justify-between gap-2 text-xs text-ink-2">
                  <span>
                    <D value={r.line.transactionDate} />
                    {r.state !== "matched" && days > OLD_AFTER_DAYS ? ` · ${days} days old` : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => setFlagging(r.line)}
                    title={r.line.flagged ? "Flagged for review. Click to see the note or remove the flag." : "Flag this transaction for review"}
                    aria-label={r.line.flagged ? "Flagged for review" : "Flag this transaction"}
                    className={r.line.flagged ? "text-red-600" : "opacity-60 hover:opacity-100"}
                  >
                    <FlagIcon filled={r.line.flagged} />
                  </button>
                </p>
                <p className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate">{r.line.description || "—"}</span>
                  <InOutAmount amount={r.line.amount} />
                </p>
                {r.line.flagged && r.line.flagNote && <p className="mt-1 text-xs italic text-[var(--status-critical-text)]">Flagged: {r.line.flagNote}</p>}
              </div>
              <div className={`${CARD} ${TONE[r.state]}`}>
                {match.length === 0 ? (
                  <p className="flex h-full items-center justify-center text-[var(--status-critical-text)]">No transaction found</p>
                ) : (
                  match.map((m, k) => (
                    <div key={k}>
                      <p className="text-xs text-ink-2">
                        <D value={m.date} />
                        {r.state === "likely" && r.suggestion ? ` · ${r.suggestion.score}% sure` : ""}
                        {r.cheque ? ` · cheque date · ${r.cheque.score}% sure` : ""}
                        {r.combo.length > 1 && k === 0 ? ` · ${r.combo.length} entries add up to ${fmt(r.line.amount)}` : ""}
                      </p>
                      <p className="flex items-center justify-between gap-3">
                        <span className="min-w-0 truncate">{m.text}</span>
                        <InOutAmount amount={m.amount} />
                      </p>
                    </div>
                  ))
                )}
              </div>
              <div className="col-span-3 flex items-center justify-end gap-2 lg:col-span-1 lg:flex-col lg:items-stretch lg:justify-center">
                {r.state === "matched" ? (
                  <>
                    <StatusPill tone="success">Matched</StatusPill>
                    <button type="button" disabled={busy || locked} onClick={() => unmatchLine(r.line)} className="text-xs text-red-600 hover:underline disabled:opacity-40">
                      Undo match
                    </button>
                  </>
                ) : (
                  <>
                    {r.cheque && (
                      <button type="button" disabled={busy || locked} onClick={() => confirmCheque(r.line, r.cheque!)} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50">
                        Clear cheque
                      </button>
                    )}
                    {(r.suggestion || r.combo.length > 0) && (
                      <button type="button" disabled={busy || locked} onClick={() => (r.suggestion ? confirmSuggested(r.line, r.suggestion) : confirmCombination(r.line, r.combo))} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50">
                        OK
                      </button>
                    )}
                    <button type="button" disabled={busy || locked} onClick={() => setFindingFor(r.line)} className="rounded border border-[var(--card-border)] px-3 py-1.5 text-sm text-[var(--text-primary)] hover:bg-[var(--surface-muted-bg)] disabled:opacity-40">
                      Find or create
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
        {shown.length === 0 && (
          <p className="rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] p-6 text-center text-sm text-[var(--text-secondary)]">
            {!hasStatement ? "No statement transactions imported yet. Upload your bank statement to begin." : filter === "todo" ? "Nothing left to do. Every bank line is matched." : "Nothing here."}
          </p>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-[var(--card-border)] pt-4">
        <p className="text-xs text-[var(--text-secondary)]">{history.length > 0 ? `${history.length} past reconciliation${history.length === 1 ? "" : "s"} on record` : "No reconciliations recorded yet"}</p>
        <div className="flex items-center gap-2">
          <label className="text-xs text-[var(--text-secondary)]">Reconcile up to</label>
          <DatePicker max={today} value={reconcileEnd} onChange={setReconcileEnd} className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-36" />
          <button type="button" disabled={busy} onClick={handleMarkReconciled} className="rounded bg-gray-900 px-4 py-1.5 text-sm text-white hover:bg-gray-800 disabled:opacity-50">
            Mark Reconciled
          </button>
        </div>
      </div>

      {dialog}

      {showImports && <StatementImportsModal bankAccountId={bankAccountId} onClose={() => setShowImports(false)} onChanged={load} />}
      {showUpload && <UploadStatementModal bankAccountId={bankAccountId} onClose={() => setShowUpload(false)} onImported={load} />}
      {findingFor && (
        <LinePanel
          bankAccountId={bankAccountId}
          bankLedgerId={workspace.bankAccount.chartOfAccountsLink}
          line={findingFor}
          ledger={workspace.unmatchedLedger}
          accounts={offsetAccounts}
          locked={lockedOn(findingFor.transactionDate)}
          onClose={() => setFindingFor(null)}
          onDone={load}
          chequeCandidates={chequeMatches[findingFor.id] ?? []}
          onConfirmCheque={(c) => confirmCheque(findingFor, c)}
          onRecordPayment={() => recordPayment(findingFor)}
          onFlag={() => setFlagging(findingFor)}
        />
      )}
      {recording && (
        <NewPaymentModal
          formOptions={recording.options}
          fixedDirection={recording.line.amount >= 0 ? "money_in" : "money_out"}
          prefill={{ amount: Math.abs(recording.line.amount), date: recording.line.transactionDate, accountId: workspace.bankAccount.chartOfAccountsLink }}
          onCancel={() => setRecording(null)}
          onDone={() => {
            setRecording(null);
            load();
          }}
        />
      )}
      {showDifference && (
        <DifferencePanel
          statementBalance={workspace.statementBalance}
          ledgerBalance={workspace.ledgerBalance}
          unmatchedBank={unmatchedBank}
          unmatchedLedger={workspace.unmatchedLedger}
          locked={lockedOn}
          onClassify={(l) => {
            setShowDifference(false);
            setClassifyingLine(l);
          }}
          onClose={() => setShowDifference(false)}
        />
      )}
      {flagging && <FlagDialog line={flagging} onClose={() => setFlagging(null)} onDone={load} />}
      {classifyingLine && <ClassifyLedgerModal bankAccountId={bankAccountId} line={classifyingLine} onClose={() => setClassifyingLine(null)} onClassified={load} />}

      {showReopen && latest && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-[var(--bg-overlay)]" onClick={() => setShowReopen(false)} />
          <div className="relative w-full max-w-sm space-y-3 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] p-5 shadow-lg">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">Reopen reconciliation</h2>
            <p className="text-xs text-[var(--text-secondary)]">Admin-only. This is recorded with your name, the time, and the reason below.</p>
            <textarea value={reopenReason} onChange={(e) => setReopenReason(e.target.value)} placeholder="Reason for reopening" className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full" rows={3} />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowReopen(false)} className="rounded px-4 py-1.5 text-sm text-[var(--text-secondary)] hover:bg-[var(--surface-muted-bg)]">
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !reopenReason.trim()}
                onClick={() => handleReopen(latest.id)}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50"
              >
                Reopen
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
