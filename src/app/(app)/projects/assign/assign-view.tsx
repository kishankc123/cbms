"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Input, Select } from "@/components/ui/field";
import { StatusPill } from "@/components/ui/status-pill";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useProblem } from "@/components/problem-dialog";
import { useToast } from "@/components/ui/toast";
import { DatePicker } from "@/components/calendar/date-picker";
import { formatDate, type CalendarSystem } from "@/lib/calendar";
import { formatMoney } from "@/lib/ledger/daybook-export";
import type { AssignableRow, MovableKind } from "@/lib/projects/move";
import { assignEntriesToProject, listAssignableEntries } from "../actions";

const th = "border-b border-line bg-app px-2.5 py-1.5 text-xs font-medium text-ink-2 whitespace-nowrap";
const td = "border-b border-line px-2.5 py-1.5 whitespace-nowrap";
const KIND = { expense: "Expense", purchase_bill: "Purchase", sales_invoice: "Sale" } as const;

type Project = { id: string; name: string; closed: boolean };

export function AssignView({ projects, calendar }: { projects: Project[]; calendar: CalendarSystem }) {
  const router = useRouter();
  const ask = useConfirm();
  const toast = useToast();
  const { report, dialog } = useProblem();
  const [kind, setKind] = useState<MovableKind | "all">("all");
  const [show, setShow] = useState("none");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [rows, setRows] = useState<AssignableRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ number: string; reason: string }[]>([]);
  const key = (r: AssignableRow) => `${r.kind}:${r.id}`;
  const openProjects = projects.filter((p) => !p.closed);

  async function load() {
    setBusy(true);
    setFailed([]);
    try {
      const res = await listAssignableEntries({ kind, show, search, from: from || null, to: to || null });
      setRows(res.rows);
      setMore(res.more);
      setPicked(new Set());
    } catch (e) {
      report(e instanceof Error ? e.message : "Couldn't load the entries.", null);
    } finally {
      setBusy(false);
    }
  }

  const selectable = (rows ?? []).filter((r) => !r.split);
  const allOn = selectable.length > 0 && selectable.every((r) => picked.has(key(r)));

  async function assign() {
    const chosen = (rows ?? []).filter((r) => picked.has(key(r)));
    if (chosen.length === 0) return report("Tick the entries to assign first.", null);
    const name = target ? (projects.find((p) => p.id === target)?.name ?? "") : "";
    const sentence = target ? `Assign ${chosen.length} ${chosen.length === 1 ? "entry" : "entries"} to ${name}?` : `Take ${chosen.length} ${chosen.length === 1 ? "entry" : "entries"} off their projects?`;
    if (!(await ask(`${sentence} Each one gets a small voucher that moves its cost or revenue to the project. The books don't change, and editing or voiding an entry later takes its voucher back with it.`, { confirmLabel: target ? "Assign" : "Take off" }))) return;
    setBusy(true);
    try {
      const res = await assignEntriesToProject({ items: chosen.map((r) => ({ kind: r.kind, id: r.id, label: r.number })), projectId: target || null, reason });
      setFailed(res.failed);
      toast.success(`${res.moved} moved${res.unchanged ? `, ${res.unchanged} already there` : ""}${res.failed.length ? `, ${res.failed.length} could not be moved` : ""}`);
      router.refresh();
      const again = await listAssignableEntries({ kind, show, search, from: from || null, to: to || null });
      setRows(again.rows);
      setMore(again.more);
      setPicked(new Set());
    } catch (e) {
      report(e instanceof Error ? e.message : "That didn't work. Try again.", null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/projects", label: "Back to Projects" }} title="Assign entries" description="Assign earlier expenses, purchases and sales to a project, or move them to another one. Works on any entry, including reconciled and paid ones." />

      <section className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-3">
        <label className="text-xs text-ink-2">
          Entries
          <Select value={kind} onChange={(e) => setKind(e.target.value as MovableKind | "all")} className="mt-1 w-40">
            <option value="all">All</option>
            <option value="expense">Expenses</option>
            <option value="purchase_bill">Purchases</option>
            <option value="sales_invoice">Sales</option>
          </Select>
        </label>
        <label className="text-xs text-ink-2">
          Show
          <Select value={show} onChange={(e) => setShow(e.target.value)} className="mt-1 w-52">
            <option value="none">Not assigned to a project</option>
            <option value="any">Assigned to any project</option>
            <option value="all">All</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="text-xs text-ink-2">
          From
          <DatePicker value={from} onChange={setFrom} max={to || undefined} className="mt-1 h-8 w-36 rounded-md border border-line-strong bg-surface px-2 text-[13px]" />
        </label>
        <label className="text-xs text-ink-2">
          To
          <DatePicker value={to} onChange={setTo} min={from || undefined} className="mt-1 h-8 w-36 rounded-md border border-line-strong bg-surface px-2 text-[13px]" />
        </label>
        <label className="text-xs text-ink-2">
          Search
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Number, supplier, customer" className="mt-1 w-56" onKeyDown={(e) => e.key === "Enter" && void load()} />
        </label>
        <Button variant="primary" loading={busy} onClick={load}>
          Show entries
        </Button>
      </section>

      {rows !== null && (
        <>
          {rows.length === 0 ? (
            <p className="rounded-lg border border-line bg-surface p-4 text-[13px] text-ink-2">No entries match.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr className="text-left">
                    <th className={`${th} w-8`}>
                      <input type="checkbox" aria-label="Tick all" checked={allOn} onChange={(e) => setPicked(e.target.checked ? new Set(selectable.map(key)) : new Set())} />
                    </th>
                    <th className={th}>Date</th>
                    <th className={th}>Entry</th>
                    <th className={th}>From or to</th>
                    <th className={th}>What</th>
                    <th className={`${th} text-right`}>Amount</th>
                    <th className={th}>Project now</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={key(r)} className={picked.has(key(r)) ? "bg-[var(--surface-muted-bg)]" : ""}>
                      <td className={td}>
                        <input
                          type="checkbox"
                          aria-label={`Tick ${r.number}`}
                          disabled={r.split}
                          checked={picked.has(key(r))}
                          onChange={(e) =>
                            setPicked((p) => {
                              const next = new Set(p);
                              if (e.target.checked) next.add(key(r));
                              else next.delete(key(r));
                              return next;
                            })
                          }
                        />
                      </td>
                      <td className={td}>{formatDate(r.date, calendar, "short")}</td>
                      <td className={td}>
                        {KIND[r.kind]} {r.number}
                      </td>
                      <td className={`${td} text-ink-2`}>{r.party}</td>
                      <td className={`${td} max-w-64 truncate text-ink-2`} title={r.text}>
                        {r.text}
                      </td>
                      <td className={`${td} tnum text-right`}>{formatMoney(r.amount)}</td>
                      <td className={td}>{r.split ? <StatusPill tone="neutral">Split across projects</StatusPill> : (r.projectName ?? <span className="text-ink-2">–</span>)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {more && <p className="text-xs text-ink-2">Showing the latest 200. Narrow the dates or search to see others.</p>}

          {rows.length > 0 && (
            <section className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-3">
              <p className="self-center text-[13px] text-ink">
                {picked.size} {picked.size === 1 ? "entry" : "entries"} ticked
              </p>
              <label className="text-xs text-ink-2">
                Assign to
                <Select value={target} onChange={(e) => setTarget(e.target.value)} className="mt-1 w-56">
                  <option value="">No project (take off)</option>
                  {openProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="text-xs text-ink-2">
                Reason (optional)
                <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Recorded before projects were used" className="mt-1 w-72" />
              </label>
              <Button variant="primary" loading={busy} disabled={picked.size === 0} onClick={assign}>
                Assign
              </Button>
            </section>
          )}
          {failed.length > 0 && (
            <section className="rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] p-3 text-[13px] text-[var(--warning-text)]">
              <p className="font-medium">These could not be moved</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                {failed.map((f, i) => (
                  <li key={i}>
                    {f.number}: {f.reason}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {dialog}
    </div>
  );
}
