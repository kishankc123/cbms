"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/field";
import { AmountInput } from "@/components/ui/amount-input";
import { DatePicker } from "@/components/calendar/date-picker";
import { useProblem } from "@/components/problem-dialog";
import { useToast } from "@/components/ui/toast";
import { formatDate, type CalendarSystem } from "@/lib/calendar";
import { sharesProblem, type EmployeeAllocationRow, type Share } from "@/lib/projects/allocation-rules";
import { saveProjectAllocation } from "./actions";

type Project = { id: string; name: string; closed: boolean };
const th = "border-b border-line bg-app px-2.5 py-1.5 text-xs font-medium text-ink-2 whitespace-nowrap";
const td = "border-b border-line px-2.5 py-1.5";
let rowKey = 0;

export function AllocationView({ rows, projects, canEdit, today, calendar }: { rows: EmployeeAllocationRow[]; projects: Project[]; canEdit: boolean; today: string; calendar: CalendarSystem }) {
  const router = useRouter();
  const toast = useToast();
  const { report, dialog } = useProblem();
  const [editing, setEditing] = useState<EmployeeAllocationRow | null>(null);
  const [from, setFrom] = useState(today);
  const [parts, setParts] = useState<{ key: number; projectId: string; percent: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const name = (id: string) => projects.find((p) => p.id === id)?.name ?? "Project";
  const text = (shares: Share[]) => (shares.length === 0 ? "Not shared: all company overhead" : shares.map((s) => `${name(s.projectId)} ${s.percent}%`).join(", "));
  const total = parts.reduce((s, p) => s + (Number(p.percent) || 0), 0);

  function open(r: EmployeeAllocationRow) {
    setEditing(r);
    setFrom(today);
    setParts((r.current?.shares ?? []).map((s) => ({ key: ++rowKey, projectId: s.projectId, percent: String(s.percent) })));
  }

  async function save() {
    if (!editing) return;
    const shares = parts.filter((p) => p.projectId || p.percent).map((p) => ({ projectId: p.projectId, percent: Number(p.percent) }));
    const problem = sharesProblem(shares);
    if (problem) return report(problem, null);
    setSaving(true);
    try {
      await saveProjectAllocation({ employeeId: editing.employeeId, effectiveFrom: from, shares });
      toast.success("Saved");
      setEditing(null);
      router.refresh();
    } catch (e) {
      report(e instanceof Error ? e.message : "That didn't work. Try again.", null);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Project allocation" description="Share each employee's time between projects. When a salary sheet is finalised, their pay, allowances, incentives and the employer's contributions are split by these shares. What is not shared stays company overhead. A sheet already finalised is never changed." />
      {rows.length === 0 ? (
        <p className="rounded-lg border border-line bg-surface p-4 text-[13px] text-ink-2">There are no active employees yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="text-left">
                <th className={th}>Employee</th>
                <th className={th}>Shared between projects now</th>
                <th className={th}>Starts</th>
                <th className={th}>Later change</th>
                {canEdit && <th className={th} />}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.employeeId}>
                  <td className={td}>
                    {r.name} <span className="text-ink-2">{r.code}</span>
                  </td>
                  <td className={td}>{text(r.current?.shares ?? [])}</td>
                  <td className={`${td} text-ink-2`}>{r.current ? formatDate(r.current.effectiveFrom, calendar, "long") : "–"}</td>
                  <td className={`${td} text-ink-2`}>{r.upcoming ? `From ${formatDate(r.upcoming.effectiveFrom, calendar, "long")}: ${text(r.upcoming.shares)}` : ""}</td>
                  {canEdit && (
                    <td className={`${td} text-right`}>
                      <Button size="sm" onClick={() => open(r)}>
                        Change
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <Modal
          title={`Project shares: ${editing.name}`}
          description="Applies to salary sheets for the month you choose and after. Earlier sheets are not changed."
          size="md"
          onClose={() => setEditing(null)}
          dismissible={!saving}
          footer={
            <>
              <Button variant="ghost" onClick={() => setEditing(null)} disabled={saving}>
                Cancel
              </Button>
              <Button variant="primary" loading={saving} onClick={save}>
                Save
              </Button>
            </>
          }
        >
          <label className="mb-3 block text-xs font-medium text-ink-2">
            From the month of
            <DatePicker value={from} onChange={setFrom} className="mt-1 h-8 w-44 rounded-md border border-line-strong bg-surface px-2 text-[13px]" />
          </label>
          <div className="mb-1.5 flex items-center justify-between">
            <h3 className="text-xs font-medium text-ink-2">Shares</h3>
            <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={() => setParts((p) => [...p, { key: ++rowKey, projectId: "", percent: "" }])}>
              Add a project
            </Button>
          </div>
          {parts.length === 0 ? (
            <p className="text-xs text-ink-2">No project shares: all of this employee&apos;s cost is company overhead.</p>
          ) : (
            <ul className="space-y-2">
              {parts.map((p) => (
                <li key={p.key} className="grid grid-cols-[minmax(0,1fr)_6rem_2rem] items-center gap-2">
                  <Select aria-label="Project" value={p.projectId} onChange={(e) => setParts((all) => all.map((x) => (x.key === p.key ? { ...x, projectId: e.target.value } : x)))}>
                    <option value="">Choose a project</option>
                    {projects.map((pr) => (
                      <option key={pr.id} value={pr.id} disabled={parts.some((x) => x.projectId === pr.id && x.key !== p.key)}>
                        {pr.name}
                        {pr.closed ? " (closed)" : ""}
                      </option>
                    ))}
                  </Select>
                  <AmountInput aria-label="Share in percent" value={p.percent} onChange={(e) => setParts((all) => all.map((x) => (x.key === p.key ? { ...x, percent: e.target.value } : x)))} placeholder="%" />
                  <button type="button" aria-label="Remove this share" onClick={() => setParts((all) => all.filter((x) => x.key !== p.key))} className="flex h-8 w-8 items-center justify-center rounded-md text-ink-2 hover:bg-hover hover:text-ink">
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className={`mt-3 text-xs ${total > 100 ? "text-[var(--danger-text)]" : "text-ink-2"}`}>{total > 100 ? `The shares add up to ${total}%, more than 100%.` : `Company overhead: ${Math.round((100 - total) * 100) / 100}%`}</p>
        </Modal>
      )}
      {dialog}
    </div>
  );
}
