"use client";

import { Fragment, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useProblem } from "@/components/problem-dialog";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Field, Input, Select } from "@/components/ui/field";
import { StatusPill } from "@/components/ui/status-pill";
import { DatePicker } from "@/components/calendar/date-picker";
import { D } from "@/components/calendar/date-text";
import { AmountInput } from "@/components/ui/amount-input";
import { controlClass } from "@/components/ui/field";
import { ExpenseFormModal } from "../../../expenses/expense-form-modal";
import { CountForm } from "../../../reports/daybook/cash-count";
import type { CashWorkspace, HistoryRow, ReconEntry } from "@/lib/ledger/cash-reconcile";
import { settle } from "@/lib/ledger/cash-reconcile-rules";
import { explainExcessAction, getCashWorkspaceAction, getReconEntriesAction, reopenCashReconciliationAction, signOffCashAction, undoReopenedAdjustmentAction } from "../../cash-actions";

const th = "border-b border-line bg-app px-2.5 py-1.5 text-left text-xs font-medium text-ink-2";
const td = "border-b border-line px-2.5 py-1.5 align-top";
const money = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = (n: number) => (n < 0 ? `(${money.format(Math.abs(n))})` : money.format(n));

type ExpenseForm = { vendors: { id: string; name: string }[]; categoryAccounts: React.ComponentProps<typeof ExpenseFormModal>["categoryAccounts"]; cashBankAccounts: React.ComponentProps<typeof ExpenseFormModal>["cashBankAccounts"]; vatRate: number };

export function CashReconciliation({
  bankAccountId,
  accountName,
  initial,
  today,
  history,
  canEdit,
  canReopen,
  expenseForm,
  incomeAccounts,
  shortExcessName,
}: {
  bankAccountId: string;
  accountName: string;
  initial: CashWorkspace;
  today: string;
  history: HistoryRow[];
  canEdit: boolean;
  canReopen: boolean;
  expenseForm: ExpenseForm | null;
  incomeAccounts: { id: string; label: string }[];
  shortExcessName: string;
}) {
  const router = useRouter();
  const ask = useConfirm();
  const toast = useToast();
  const { report, dialog } = useProblem();
  const [ws, setWs] = useState(initial);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [useCount, setUseCount] = useState(Boolean(initial.count));
  const [adjust, setAdjust] = useState(false);
  // A bank account reconciled by ticking: the balance as per the bank, typed in, is the proof instead of a count.
  const [bankBalance, setBankBalance] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [counting, setCounting] = useState(false);
  const [explainShort, setExplainShort] = useState<HistoryRow | null>(null);
  const [explainOver, setExplainOver] = useState<HistoryRow | null>(null);
  const [reopening, setReopening] = useState<HistoryRow | null>(null);
  // The two tabs, and the history's search, filters and opened rows (a row's entries are fetched the first time it is opened).
  const [tab, setTab] = useState<"center" | "history">("center");
  const [q, setQ] = useState("");
  const [proofFilter, setProofFilter] = useState("");
  const [diffFilter, setDiffFilter] = useState("");
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [entriesOf, setEntriesOf] = useState<Record<string, ReconEntry[] | "loading">>({});

  const totals = useMemo(() => {
    let cashIn = 0;
    let cashOut = 0;
    for (const l of ws.lines) if (ticked.has(l.id)) {
      cashIn += l.cashIn;
      cashOut += l.cashOut;
    }
    return { cashIn: Math.round(cashIn * 100) / 100, cashOut: Math.round(cashOut * 100) / 100 };
  }, [ws.lines, ticked]);
  const bankTyped = bankBalance.trim() === "" || !Number.isFinite(parseFloat(bankBalance)) ? null : parseFloat(bankBalance);
  const counted = ws.bank ? bankTyped : useCount && ws.count ? ws.count.total : null;
  const proofWord = ws.bank ? "bank balance" : "count";
  const s = settle({ opening: ws.opening, cashIn: totals.cashIn, cashOut: totals.cashOut, counted, adjust: false });
  const hasDifference = s.difference !== null && Math.abs(s.difference) >= 0.005;
  const closing = adjust && hasDifference && counted !== null ? counted : s.booksBefore;
  const untickedCount = ws.lines.length - ticked.size;
  // The day this reconciliation is "up to": the latest entry ticked, or the cut-off when none is. A short or excess is posted on it.
  const adjustDate = ws.lines.reduce((d, l) => (ticked.has(l.id) && l.date > d ? l.date : d), ticked.size > 0 ? "" : ws.asOf) || ws.asOf;

  /** A reopened reconciliation whose short or excess is still in the books: reverse it. */
  async function undoAdjustment(h: HistoryRow) {
    const word = h.adjustment < 0 ? "short" : "excess";
    if (!(await ask(`Undo the ${money.format(Math.abs(h.adjustment))} ${word} posted at the reconciliation up to ${h.through}? A reversing entry is posted, so your books no longer carry this ${word}. The original stays in the journal, marked reversed.`, { confirmLabel: `Undo ${word}`, danger: true }))) return;
    setBusy(true);
    try {
      await undoReopenedAdjustmentAction({ reconId: h.id, bankAccountId });
      toast.success(`The ${word} was undone.`);
    } catch (e) {
      report(e instanceof Error ? e.message : `Could not undo the ${word}`, null);
      return;
    } finally {
      setBusy(false);
    }
    await load(ws.asOf);
    router.refresh();
  }

  async function load(asOf: string) {
    setBusy(true);
    try {
      const next = await getCashWorkspaceAction({ bankAccountId, asOf });
      setWs(next);
      setTicked(new Set());
      setUseCount(Boolean(next.count));
      setAdjust(false);
      setBankBalance("");
      return next;
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not load the entries", null);
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) =>
    setTicked((t) => {
      const n = new Set(t);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  // The entry ticked or unticked last: holding Shift while clicking another one sets every entry between the two the same way.
  const anchor = useRef<string | null>(null);
  function pick(id: string, shift: boolean) {
    const from = shift && anchor.current ? ws.lines.findIndex((l) => l.id === anchor.current) : -1;
    const to = ws.lines.findIndex((l) => l.id === id);
    if (from < 0 || to < 0) toggle(id);
    else {
      const on = !ticked.has(id);
      const [a, b] = from < to ? [from, to] : [to, from];
      setTicked((t) => {
        const n = new Set(t);
        for (const l of ws.lines.slice(a, b + 1)) {
          if (on) n.add(l.id);
          else n.delete(l.id);
        }
        return n;
      });
    }
    anchor.current = id;
  }
  const allTicked = ws.lines.length > 0 && ticked.size === ws.lines.length;

  async function reconcile() {
    if (untickedCount > 0 && ws.lines.length > 0 && ticked.size > 0) {
      if (!(await ask(`${untickedCount} ${untickedCount === 1 ? "entry is" : "entries are"} not ticked. ${untickedCount === 1 ? "It stays" : "They stay"} open for the next reconciliation.`, { confirmLabel: "Reconcile" }))) return;
    }
    if (hasDifference && !adjust) {
      const word = ws.bank ? ((s.difference ?? 0) < 0 ? "lower" : "higher") : (s.difference ?? 0) < 0 ? "short" : "over";
      if (!(await ask(`The ${proofWord} is ${money.format(Math.abs(s.difference ?? 0))} ${word} ${ws.bank ? "than" : "against"} the books. Reconcile without adjusting it? Your books will keep saying ${money.format(s.booksBefore)}.`, { confirmLabel: "Reconcile anyway" }))) return;
    }
    if (adjust && hasDifference) {
      if (!(await ask(`Post the ${money.format(Math.abs(s.difference ?? 0))} ${(s.difference ?? 0) < 0 ? "short" : "excess"} to ${shortExcessName}, dated ${adjustDate}? This changes your books so they agree with the count.`, { confirmLabel: "Post and reconcile" }))) return;
    }
    setBusy(true);
    try {
      await signOffCashAction({ bankAccountId, asOf: ws.asOf, lineIds: [...ticked], useCount: useCount && Boolean(ws.count), adjust: !ws.bank && adjust && hasDifference, bankBalance: ws.bank ? bankTyped : null, note });
      toast.success(`Reconciled up to ${ws.asOf}. Closing balance ${money.format(closing)}.`);
      setNote("");
      await load(ws.asOf);
      router.refresh();
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not reconcile", null);
    } finally {
      setBusy(false);
    }
  }

  const filteredHistory = history.filter((h) => {
    const text = `${h.by} ${h.note} ${h.asOf} ${h.through} ${h.at}`.toLowerCase();
    if (q.trim() && !text.includes(q.trim().toLowerCase())) return false;
    if (proofFilter && h.kind !== proofFilter) return false;
    const hasDiff = h.difference !== null && Math.abs(h.difference) >= 0.005;
    if (diffFilter === "with" && !hasDiff) return false;
    if (diffFilter === "none" && hasDiff) return false;
    return true;
  });

  async function toggleRow(id: string) {
    const next = new Set(opened);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setOpened(next);
    if (next.has(id) && !entriesOf[id]) {
      setEntriesOf((m) => ({ ...m, [id]: "loading" }));
      try {
        const rows = await getReconEntriesAction({ reconId: id });
        setEntriesOf((m) => ({ ...m, [id]: rows }));
      } catch (e) {
        setEntriesOf((m) => ({ ...m, [id]: [] }));
        report(e instanceof Error ? e.message : "Could not load the entries", null);
      }
    }
  }

  const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  return (
    <div className="space-y-5">
      <div className="flex gap-1 border-b border-line">
        {(["center", "history"] as const).map((t) => (
          <button key={t} type="button" onClick={() => setTab(t)} className={`relative inline-flex h-9 items-center whitespace-nowrap border-b-2 px-3 text-[13px] transition-colors ${tab === t ? "border-accent font-medium text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}>
            {t === "center" ? "Reconciliation center" : <>History <span className="ml-1 text-ink-2">({history.length})</span></>}
          </button>
        ))}
      </div>

      {tab === "center" && (
        <>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg bg-surface-2 px-3 py-2 text-[13px]">
        {ws.last ? (
          <>
            <span>
              <span className="text-ink-2">Reconciled through</span> <span className="font-medium"><D value={ws.last.through} /></span>
            </span>
            <span>
              <span className="text-ink-2">Closing</span> <span className="font-medium tabular-nums">{money.format(ws.last.closing)}</span>
              <span className="text-ink-2">{ws.last.kind === "counted" ? (ws.bank ? ", checked with the bank" : ", counted") : ws.bank ? ", not checked with the bank" : ", not counted"}</span>
            </span>
          </>
        ) : (
          <span className="text-ink-2">Nothing reconciled yet</span>
        )}
        <StatusPill tone={ws.lines.length > 0 ? "action" : "success"}>{ws.lines.length > 0 ? `${ws.lines.length} ${ws.lines.length === 1 ? "entry" : "entries"} to reconcile` : "Nothing to reconcile"}</StatusPill>
        {ws.last && (
          <span className="ml-auto text-xs text-ink-2">
            Last reconciled <D value={ws.last.at.slice(0, 10)} /> at {time(ws.last.at)}{ws.last.by ? ` by ${ws.last.by}` : ""}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <Field label="Show entries up to">
          <DatePicker id="cash-asof" value={ws.asOf} max={today} onChange={(v) => v && v !== ws.asOf && void load(v)} className={`${controlClass} w-44`} />
        </Field>
        <Button onClick={() => setTicked(allTicked ? new Set() : new Set(ws.lines.map((l) => l.id)))} disabled={ws.lines.length === 0 || !canEdit}>
          {allTicked ? "Untick all" : "Select all up to this date"}
        </Button>
        {ws.remembered.length > 0 && canEdit && (
          <Button onClick={() => setTicked(new Set(ws.remembered))}>Tick again what was ticked before ({ws.remembered.length})</Button>
        )}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <section className="rounded-lg border border-line bg-surface p-2">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  <th className={`${th} w-8`}>
                    <input type="checkbox" aria-label="Tick all" checked={allTicked} disabled={ws.lines.length === 0 || !canEdit} onChange={() => setTicked(allTicked ? new Set() : new Set(ws.lines.map((l) => l.id)))} />
                  </th>
                  <th className={th}>Date</th>
                  <th className={th}>Reference</th>
                  <th className={th}>Particulars</th>
                  <th className={`${th} text-right`}>In</th>
                  <th className={`${th} text-right`}>Out</th>
                </tr>
              </thead>
              <tbody>
                {ws.lines.map((l) => (
                  <tr key={l.id} onClick={canEdit ? (e) => pick(l.id, e.shiftKey) : undefined} className={`transition-colors hover:bg-hover ${canEdit ? "cursor-pointer select-none" : ""} ${ticked.has(l.id) ? "bg-hover" : ""}`}>
                    <td className={td}>
                      <input type="checkbox" aria-label={`Tick ${l.label}`} checked={ticked.has(l.id)} disabled={!canEdit} onClick={(e) => { e.stopPropagation(); pick(l.id, e.shiftKey); }} onChange={() => {}} />
                    </td>
                    <td className={td}>
                      <D value={l.date} />
                    </td>
                    <td className={td}>{l.reference}</td>
                    <td className={`${td} text-ink-2`}>{l.label}</td>
                    <td className={`${td} text-right tabular-nums`}>{l.cashIn ? money.format(l.cashIn) : ""}</td>
                    <td className={`${td} text-right tabular-nums`}>{l.cashOut ? money.format(l.cashOut) : ""}</td>
                  </tr>
                ))}
                {adjust && hasDifference && (
                  <tr className="bg-hover">
                    <td className={td}>
                      <input type="checkbox" checked disabled aria-label="Adjustment, posted when you reconcile" />
                    </td>
                    <td className={td}>
                      <D value={adjustDate} />
                    </td>
                    <td className={td}>{(s.difference ?? 0) < 0 ? "CASH-SHORT" : "CASH-EXCESS"}</td>
                    <td className={`${td} text-ink-2`}>{(s.difference ?? 0) < 0 ? "Cash short found at count" : "Cash excess found at count"} (posted when you reconcile)</td>
                    <td className={`${td} text-right tabular-nums`}>{(s.difference ?? 0) > 0 ? money.format(s.difference ?? 0) : ""}</td>
                    <td className={`${td} text-right tabular-nums`}>{(s.difference ?? 0) < 0 ? money.format(Math.abs(s.difference ?? 0)) : ""}</td>
                  </tr>
                )}
                {ws.lines.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-ink-3">
                      {ws.last ? "Nothing new to reconcile up to this date." : "No cash entries up to this date."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* The working panel stays in view while the list of entries scrolls. */}
        <div className="space-y-3 lg:sticky lg:top-[calc(var(--topbar-h)+1rem)] lg:max-h-[calc(100vh-var(--topbar-h)-2rem)] lg:overflow-y-auto">
          <section className="rounded-lg border border-line bg-surface p-3.5 text-[13px]">
            <Row label="Opening (last reconciled)" value={money.format(ws.opening)} />
            <Row label="+ Ticked cash in" value={money.format(totals.cashIn)} />
            <Row label="− Ticked cash out" value={money.format(totals.cashOut)} />
            {adjust && hasDifference && <Row label={(s.difference ?? 0) < 0 ? "Short adjusted" : "Excess adjusted"} value={fmt(s.difference ?? 0)} />}
            <div className="mt-1 flex justify-between border-t border-line pt-1.5 font-medium text-ink">
              <span>Closing balance</span>
              <span className="tabular-nums">{money.format(closing)}</span>
            </div>
            {untickedCount > 0 && <p className="mt-1.5 text-xs text-ink-2">{untickedCount === 1 ? "1 entry is not ticked and stays open." : `${untickedCount} entries are not ticked and stay open.`}</p>}
            <p className="mt-1 text-xs text-ink-3">Your ledger holds {money.format(ws.ledgerBalance)} up to this date.</p>
          </section>

          {ws.bank && (
            <section className="rounded-lg border border-line bg-surface p-3.5 text-[13px]">
              <p className="mb-1 font-medium text-ink">
                Balance as per the bank <span className="font-normal text-ink-2">(optional)</span>
              </p>
              <p className="mb-2 text-xs text-ink-2">The balance your bank shows for {ws.asOf}, from its app, passbook or a statement you can read but not upload. It is the proof that the entries you ticked are right.</p>
              <AmountInput bare type="number" step="0.01" value={bankBalance} onChange={(e) => setBankBalance(e.target.value)} placeholder="0.00" aria-label="Balance as per the bank" className="h-8 w-full rounded-md border border-line-strong bg-surface px-2.5 text-right text-[13px]" />
            </section>
          )}

          {!ws.bank && (
          <section className="rounded-lg border border-line bg-surface p-3.5 text-[13px]">
            <p className="mb-1 font-medium text-ink">
              Cash counted <span className="font-normal text-ink-2">(optional)</span>
            </p>
            {ws.count ? (
              <>
                <Row label="Counted" value={money.format(ws.count.total)} />
                <p className="mt-1 text-xs text-ink-2">
                  From the Daybook count{ws.count.counter ? ` by ${ws.count.counter}` : ""}, {ws.count.byNotes ? "by notes and coins" : "total only"}. Nothing is entered again.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setUseCount((u) => !u)}>
                    {useCount ? "Don't use this count" : "Use this count"}
                  </Button>
                  {canEdit && (
                    <Button size="sm" variant="ghost" onClick={() => setCounting(true)}>
                      Change the count
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <>
                <p className="text-xs text-ink-2">No count of this account on this date.{ws.otherCountDate ? <> It was last counted on <D value={ws.otherCountDate} />.</> : null}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {canEdit && (
                    <Button size="sm" onClick={() => setCounting(true)}>
                      Count cash now
                    </Button>
                  )}
                  {ws.otherCountDate && ws.otherCountDate !== ws.asOf && ws.otherCountDate <= today && (
                    <Button size="sm" variant="ghost" onClick={() => void load(ws.otherCountDate as string)}>
                      Reconcile up to that date
                    </Button>
                  )}
                </div>
              </>
            )}
          </section>
          )}

          <section className="rounded-lg bg-surface-2 p-3.5 text-[13px]">
            {counted === null ? (
              <>
                <StatusPill tone="pending">{ws.bank ? "Not checked with the bank" : "Not counted"}</StatusPill>
                <p className="mt-1.5 text-xs text-ink-2">{ws.bank ? "You can still mark the closing balance as reconciled. It is recorded as \u201cConfirmed, not checked with the bank\u201d." : "You can still mark the closing balance as reconciled. It is recorded as \u201cConfirmed, not counted\u201d."}</p>
              </>
            ) : !hasDifference ? (
              <>
                <StatusPill tone="success">{ws.bank ? "Agrees with the bank" : "Counted and agrees"}</StatusPill>
                <p className="mt-1.5 text-xs text-ink-2">{ws.bank ? "Your books and the bank's balance are the same." : "The books and the cash counted are the same."}</p>
              </>
            ) : ws.bank ? (
              <>
                <StatusPill tone="critical">
                  {(s.difference ?? 0) < 0 ? "Bank is lower" : "Bank is higher"} by {money.format(Math.abs(s.difference ?? 0))}
                </StatusPill>
                <p className="mt-1.5 text-xs text-ink-2">
                  The bank shows {money.format(counted)}; your books say {money.format(s.booksBefore)}. Look for a missing or wrong entry, or reconcile with a note. Nothing is posted to your books.
                </p>
              </>
            ) : (
              <>
                <StatusPill tone="critical">
                  {(s.difference ?? 0) < 0 ? "Short" : "Excess"} {money.format(Math.abs(s.difference ?? 0))}
                </StatusPill>
                <p className="mt-1.5 text-xs text-ink-2">
                  Counted {money.format(counted)}; the books say {money.format(s.booksBefore)}. Adjust it so the books agree with the count, or reconcile with a note.
                </p>
                {canEdit && (
                  <Button size="sm" className="mt-2" onClick={() => setAdjust((a) => !a)}>
                    {adjust ? "Don't adjust" : `Adjust ${(s.difference ?? 0) < 0 ? "short" : "excess"} ${money.format(Math.abs(s.difference ?? 0))}`}
                  </Button>
                )}
              </>
            )}
            {canEdit && (
              <div className="mt-2">
                <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={hasDifference ? "Note about the difference (optional)" : "Note (optional)"} maxLength={300} aria-label="Note" />
              </div>
            )}
          </section>

          {canEdit && (
            <Button variant="primary" className="w-full" loading={busy} onClick={reconcile}>
              {counted === null ? "Mark closing as reconciled" : "Mark as reconciled"}
            </Button>
          )}
          {!ws.bank && (
            <p className="text-xs text-ink-3">
              Has a statement from a wallet?{" "}
              <Link href={`/bank-reconciliation/${bankAccountId}`} className="text-accent hover:underline">
                Match a statement instead
              </Link>
              .
            </p>
          )}
        </div>
      </div>

        </>
      )}

      {tab === "history" && (
        <section className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a note, a person or a date" aria-label="Search the history" className="w-64" />
            <Select value={proofFilter} onChange={(e) => setProofFilter(e.target.value)} aria-label="Proof" className="w-44">
              <option value="">All proofs</option>
              <option value="counted">{ws.bank ? "Checked with the bank" : "Counted"}</option>
              <option value="confirmed">{ws.bank ? "Confirmed, not checked" : "Confirmed, not counted"}</option>
            </Select>
            <Select value={diffFilter} onChange={(e) => setDiffFilter(e.target.value)} aria-label="Difference" className="w-44">
              <option value="">Any difference</option>
              <option value="with">With a difference</option>
              <option value="none">No difference</option>
            </Select>
          </div>
          <div className="overflow-x-auto rounded-lg border border-line bg-surface p-2">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  <th className={th}>Reconciled through</th>
                  <th className={th}>Done on</th>
                  <th className={`${th} text-right`}>Entries</th>
                  <th className={`${th} text-right`}>Opening</th>
                  <th className={`${th} text-right`}>Closing</th>
                  <th className={th}>Proof</th>
                  <th className={th}>Difference</th>
                  <th className={th}>By</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody>
                {filteredHistory.map((h) => (
                  <Fragment key={h.id}>
                    <tr onClick={() => void toggleRow(h.id)} className={`cursor-pointer transition-colors hover:bg-hover ${h.status !== "reconciled" ? "text-ink-3" : ""}`}>
                      <td className={td}>
                        <span className="font-medium">
                          <D value={h.through} />
                        </span>
                        {h.status !== "reconciled" && <p className="text-xs">Reopened{h.reopenReason ? `: ${h.reopenReason}` : ""}</p>}
                      </td>
                      <td className={`${td} text-ink-2`}>
                        <D value={h.doneAt.slice(0, 10)} />, {time(h.doneAt)}
                      </td>
                      <td className={`${td} text-right tabular-nums`}>{h.entries}</td>
                      <td className={`${td} text-right tabular-nums`}>{money.format(h.opening)}</td>
                      <td className={`${td} text-right tabular-nums`}>{money.format(h.closing)}</td>
                      <td className={td}>{h.kind === "counted" ? `${ws.bank ? "Bank balance" : "Counted"} ${money.format(h.counted ?? 0)}` : ws.bank ? "Confirmed, not checked" : "Confirmed, not counted"}</td>
                      <td className={td}>
                        {h.difference === null || Math.abs(h.difference) < 0.005 ? (
                          <span className="text-ink-2">{h.difference === null ? "" : "None"}</span>
                        ) : h.adjustment === 0 ? (
                          <span className="text-[var(--warning-text)]">
                            {ws.bank ? (h.difference < 0 ? "Bank lower by" : "Bank higher by") : h.difference < 0 ? "Short" : "Excess"} {money.format(Math.abs(h.difference))}{ws.bank ? "" : ", not adjusted"}
                          </span>
                        ) : (
                          <>
                            <span>
                              {h.adjustment < 0 ? "Short" : "Excess"} {money.format(Math.abs(h.adjustment))}
                            </span>
                            <p className={`text-xs ${h.state === "explained" ? "text-[var(--success-text)]" : "text-[var(--warning-text)]"}`}>
                              {h.state === "explained" ? "Explained" : h.state === "partly" ? `${money.format(h.explained)} explained, ${money.format(h.remaining)} not` : "Not explained yet"}
                            </p>
                          </>
                        )}
                      </td>
                      <td className={`${td} text-ink-2`}>{h.by}</td>
                      <td className={`${td} whitespace-nowrap text-right`} onClick={(e) => e.stopPropagation()}>
                        {canEdit && h.adjustment < 0 && h.remaining > 0 && expenseForm && (
                          <button type="button" onClick={() => setExplainShort(h)} className="mr-3 text-xs text-accent hover:underline">
                            Explain
                          </button>
                        )}
                        {canEdit && h.adjustment > 0 && h.remaining > 0 && (
                          <button type="button" onClick={() => setExplainOver(h)} className="mr-3 text-xs text-accent hover:underline">
                            Explain
                          </button>
                        )}
                        {canReopen && h.stranded && (
                          <button type="button" onClick={() => void undoAdjustment(h)} disabled={busy} className="mr-3 text-xs text-[var(--danger-text)] hover:underline">
                            Undo {h.adjustment < 0 ? "short" : "excess"}
                          </button>
                        )}
                        {canReopen && h.status === "reconciled" && (
                          <button type="button" onClick={() => setReopening(h)} className="text-xs text-accent hover:underline">
                            {h.latest ? "Reopen" : "Reopen back to here"}
                          </button>
                        )}
                      </td>
                    </tr>
                    {opened.has(h.id) && (
                      <tr className="bg-surface-2">
                        <td colSpan={9} className="px-3 py-2 text-xs">
                          <p className="mb-1 font-medium text-ink">{h.status === "reconciled" ? "Entries taken in" : "Entries it had taken in"}</p>
                          {entriesOf[h.id] === "loading" || !entriesOf[h.id] ? (
                            <p className="text-ink-2">Loading...</p>
                          ) : (entriesOf[h.id] as ReconEntry[]).length === 0 ? (
                            <p className="text-ink-2">None.</p>
                          ) : (
                            (entriesOf[h.id] as ReconEntry[]).map((e, i) => (
                              <div key={i} className="flex justify-between gap-3 py-0.5">
                                <span>
                                  <D value={e.date} /> · {e.reference} <span className="text-ink-2">{e.label}</span>
                                </span>
                                <span className="tabular-nums">{e.cashIn ? money.format(e.cashIn) : `-${money.format(e.cashOut)}`}</span>
                              </div>
                            ))
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
                {filteredHistory.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-6 text-center text-ink-3">
                      {history.length === 0 ? "Nothing reconciled yet. Tick the entries you have checked and mark the closing balance as reconciled." : "No reconciliation matches the search or filters."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-ink-3">Click a row to see the entries it took in.</p>
        </section>
      )}

      {counting && (
        <Modal title={`Count cash, ${accountName}`} description={`Counted on ${ws.asOf}. The same count appears in the Daybook.`} size="lg" onClose={() => setCounting(false)}>
          <CountForm
            day={ws.asOf}
            account={{
              id: ws.account.accountId,
              name: accountName,
              book: s.booksBefore,
              saved: ws.count ? { accountId: ws.account.accountId, notes: ws.count.notes, other: ws.count.other, counted: ws.count.total, book: ws.count.book, remark: ws.count.remark, updatedAt: ws.count.updatedAt } : null,
            }}
            canEdit={canEdit}
            showName={false}
            onSaved={async () => {
              setCounting(false);
              const next = await getCashWorkspaceAction({ bankAccountId, asOf: ws.asOf }).catch(() => null);
              if (next) {
                setWs((w) => ({ ...w, count: next.count }));
                setUseCount(Boolean(next.count));
              }
            }}
          />
        </Modal>
      )}

      {explainShort && expenseForm && (
        <ExpenseFormModal
          {...expenseForm}
          explain={{ reconId: explainShort.id, bankAccountId, amount: explainShort.remaining, accountName: shortExcessName }}
          onClose={() => {
            setExplainShort(null);
            router.refresh();
          }}
        />
      )}

      {explainOver && (
        <ExplainExcess
          row={explainOver}
          accounts={incomeAccounts}
          today={today}
          onClose={() => setExplainOver(null)}
          onDone={() => {
            setExplainOver(null);
            toast.success("Explained. The excess has moved to the income account.");
            router.refresh();
          }}
          bankAccountId={bankAccountId}
        />
      )}

      {reopening && (
        <ReopenDialog
          row={reopening}
          dates={(() => {
            const open = history.filter((x) => x.status === "reconciled");
            return open.slice(0, open.findIndex((x) => x.id === reopening.id) + 1).map((x) => x.through);
          })()}
          onClose={() => setReopening(null)}
          onDone={async () => {
            setReopening(null);
            toast.success("Reopened.");
            await load(ws.asOf);
            router.refresh();
          }}
          bankAccountId={bankAccountId}
        />
      )}
      {dialog}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between py-0.5">
      <span className="text-ink-2">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function ExplainExcess({ row, accounts, today, bankAccountId, onClose, onDone }: { row: HistoryRow; accounts: { id: string; label: string }[]; today: string; bankAccountId: string; onClose: () => void; onDone: () => void }) {
  const { report, dialog } = useProblem();
  const [accountId, setAccountId] = useState("");
  const [amount, setAmount] = useState(String(row.remaining));
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!accountId) return report("Choose the income account the extra cash belongs to.", null);
    setBusy(true);
    try {
      await explainExcessAction({ reconId: row.id, bankAccountId, accountId, amount: parseFloat(amount) || 0, date, note });
      onDone();
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not save", null);
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Explain the excess"
      description={`${money.format(row.remaining)} of the excess found when ${row.through} was reconciled is still unexplained. If it was money received and never recorded, move it to the income it belongs to. Your cash is not changed again.`}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Income account" required>
          <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Choose account</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount explained">
            <AmountInput bare type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="h-8 w-full rounded-md border border-line-strong bg-surface px-2.5 text-right text-[13px]" />
          </Field>
          <Field label="Date found">
            <DatePicker id="explain-date" value={date} max={today} onChange={(v) => setDate(v)} className={`${controlClass} w-full`} />
          </Field>
        </div>
        <Field label="Note">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What the money was" maxLength={300} />
        </Field>
      </div>
      {dialog}
    </Modal>
  );
}

function ReopenDialog({ row, dates, bankAccountId, onClose, onDone }: { row: HistoryRow; dates: string[]; bankAccountId: string; onClose: () => void; onDone: () => void }) {
  const { report, dialog } = useProblem();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!reason.trim()) return report("Say why it is being reopened.", null);
    setBusy(true);
    try {
      await reopenCashReconciliationAction({ reconId: row.id, bankAccountId, reason });
      onDone();
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not reopen", null);
      setBusy(false);
    }
  }
  return (
    <Modal
      title={dates.length > 1 ? "Reopen back to here" : "Reopen this reconciliation"}
      description={`${dates.length > 1 ? `This reopens ${dates.length} reconciliations, newest first: ${dates.join(", ")}. ` : ""}The entries that were ticked become open and unlocked, and are remembered so you can tick them again. ${row.adjustment !== 0 ? "A short or excess that was posted stays in your books as an entry." : ""}`}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={busy}>
            Reopen
          </Button>
        </>
      }
    >
      <Field label="Reason" required>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
      </Field>
      {dialog}
    </Modal>
  );
}
