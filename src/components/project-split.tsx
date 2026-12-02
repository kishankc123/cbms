"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AmountInput } from "@/components/ui/amount-input";
import { Field, Select } from "@/components/ui/field";
import { splitProblem } from "@/lib/projects/rules";
import { useProjectChoices } from "./project-select";

export type SplitRow = { key: number; projectId: string; amount: string };

let rowKey = 0;
export const newSplitRow = (projectId = "", amount = ""): SplitRow => ({ key: ++rowKey, projectId, amount });

/** Rows for a split an expense already has (project ids and amounts as saved). */
export const rowsFromSplits = (splits: { projectId: string | null; amount: number }[] | null | undefined): SplitRow[] | null => (splits && splits.length > 0 ? splits.map((s) => newSplitRow(s.projectId ?? "", String(s.amount))) : null);

/** The parts of a split as the server wants them, leaving out empty rows. */
export const splitsFromRows = (rows: SplitRow[]) => rows.filter((r) => r.amount.trim() !== "").map((r) => ({ projectId: r.projectId || null, amount: Number(r.amount) }));

/** What is wrong with the split on the screen, or null. `total` is the amount the parts must add up to. */
export const splitRowsProblem = (rows: SplitRow[], total: number, what = "expense") => splitProblem(total, splitsFromRows(rows), what);

const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * The "Project" field of an expense: one project, or "Split across projects" with an amount for each part (a part may be left not assigned). It draws nothing
 * unless the organization uses projects and there is one to choose. `total` is the amount the parts must add up to.
 */
export function ProjectSplitField({ projectId, onProjectId, rows, onRows, total, disabled, hint }: { projectId: string; onProjectId: (id: string) => void; rows: SplitRow[] | null; onRows: (rows: SplitRow[] | null) => void; total: number; disabled?: boolean; hint?: string }) {
  // The projects the form opened with stay choosable even if closed since: remembered once, from the first render.
  const [first] = useState(() => [projectId, ...(rows ?? []).map((r) => r.projectId)].filter(Boolean));
  const choices = useProjectChoices(first);
  const [error, setError] = useState<string | null>(null);
  if (!choices || choices.length === 0) return null;

  const sum = rows ? Math.round(rows.reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100 : 0;
  const left = Math.round((total - sum) * 100) / 100;
  const used = new Set((rows ?? []).map((r) => r.projectId));
  const update = (key: number, patch: Partial<SplitRow>) => {
    setError(null);
    onRows((rows ?? []).map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };
  const evenly = () => {
    const parts = rows ?? [];
    const cents = Math.round(total * 100);
    onRows(parts.map((r, i) => ({ ...r, amount: String((Math.floor(cents / parts.length) + (i < cents % parts.length ? 1 : 0)) / 100) })));
  };

  if (!rows) {
    return (
      <div>
        <Field label="Project (optional)" hint={hint ?? "The project this belongs to. Its costs and revenue show on the project's page."}>
          <Select data-field="project" disabled={disabled} value={projectId} onChange={(e) => onProjectId(e.target.value)}>
            <option value="">No project</option>
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.closed ? " (closed)" : ""}
              </option>
            ))}
          </Select>
        </Field>
        {!disabled && (
          <button type="button" className="mt-1 text-xs font-medium text-accent-text hover:underline" onClick={() => onRows([newSplitRow(projectId, total > 0 ? String(total) : ""), newSplitRow("", "")])}>
            Split across projects
          </button>
        )}
      </div>
    );
  }

  return (
    <fieldset data-field="project" className="rounded-md border border-line p-2.5" disabled={disabled}>
      <legend className="px-1 text-xs font-medium text-ink-2">Split across projects</legend>
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_7rem_1.75rem] items-center gap-1.5">
            <Select aria-label="Project" value={r.projectId} onChange={(e) => update(r.key, { projectId: e.target.value })}>
              <option value="">Not assigned</option>
              {choices.map((c) => (
                <option key={c.id} value={c.id} disabled={used.has(c.id) && c.id !== r.projectId}>
                  {c.name}
                  {c.closed ? " (closed)" : ""}
                </option>
              ))}
            </Select>
            <AmountInput aria-label="Amount" value={r.amount} onChange={(e) => update(r.key, { amount: e.target.value })} placeholder="0.00" />
            <button type="button" aria-label="Remove this part" onClick={() => onRows(rows.length > 2 ? rows.filter((x) => x.key !== r.key) : rows)} disabled={rows.length <= 2} className="flex h-8 w-7 items-center justify-center rounded-md text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-40">
              <Trash2 size={13} />
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className={Math.abs(left) < 0.005 ? "text-[var(--success-text)]" : "text-[var(--warning-text)]"}>
          {Math.abs(left) < 0.005 ? `Adds up to ${money(total)}` : left > 0 ? `${money(left)} still to share out (of ${money(total)})` : `${money(-left)} more than the ${money(total)}`}
        </span>
        <span className="flex items-center gap-1">
          <Button size="sm" variant="ghost" icon={<Plus size={12} />} onClick={() => onRows([...rows, newSplitRow("", left > 0 ? String(left) : "")])}>
            Add a part
          </Button>
          <Button size="sm" variant="ghost" onClick={evenly}>
            Split evenly
          </Button>
          <Button size="sm" variant="ghost" onClick={() => (setError(null), onRows(null))}>
            One project instead
          </Button>
        </span>
      </div>
      {error && <p className="mt-1 text-xs text-[var(--danger-text)]">{error}</p>}
    </fieldset>
  );
}
