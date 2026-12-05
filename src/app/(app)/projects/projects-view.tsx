"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FolderKanban, Plus } from "lucide-react";
import { Button, buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { StatStrip } from "@/components/ui/stat-strip";
import { StatusPill } from "@/components/ui/status-pill";
import { formatDate, type CalendarSystem } from "@/lib/calendar";
import { formatMoney } from "@/lib/ledger/daybook-export";
import type { ProjectFigures, ProjectRow } from "@/lib/projects/projects";
import { barFor, buildTimeline, phaseOf, type PhaseTone } from "@/lib/projects/rules";
import type { ProjectFormOptions } from "./actions";
import { EMPTY_PROJECT, ProjectFormModal } from "./project-form-modal";

type Row = ProjectRow & { figures: ProjectFigures };
type Filter = "active" | "closed";

const th = "border-b border-line bg-app px-2.5 py-1.5 text-xs font-medium text-ink-2 whitespace-nowrap";
const td = "border-b border-line px-2.5 py-1.5 whitespace-nowrap";

const BAR_FILL: Record<PhaseTone, string> = {
  success: "bg-accent",
  pending: "bg-[var(--text-2)]",
  action: "bg-[var(--warning)]",
  critical: "bg-[var(--danger)]",
  neutral: "bg-[var(--text-2)]",
};

export function ProjectsView({ projects, today, calendar, options, stockForProjects }: { projects: Row[]; today: string; calendar: CalendarSystem; options: ProjectFormOptions | null; stockForProjects: boolean }) {
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>("active");
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);

  const active = projects.filter((p) => p.status === "active");
  const shown = filter === "active" ? active : projects.filter((p) => p.status === "closed" && (showArchived || !p.archived));
  const date = (iso: string) => formatDate(iso, calendar, "short");
  const sum = (key: "revenue" | "costs") => active.reduce((s, p) => s + p.figures[key], 0);
  const timeline = buildTimeline(shown, today, calendar);
  const phases = new Map(shown.map((p) => [p.id, phaseOf({ status: p.status, startDate: p.startDate, endDate: p.endDate, budgetUsed: p.figures.budgetUsed }, today)]));

  const chip = (key: Filter, label: string, count: number) => (
    <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)} className={`rounded-full border px-3 py-1 text-xs transition-colors ${filter === key ? "border-[var(--color-primary)] bg-[var(--surface-muted-bg)] font-medium text-ink" : "border-line text-ink-2 hover:bg-hover"}`}>
      {label} <span className="text-ink-3">{count}</span>
    </button>
  );

  return (
    <div className="space-y-4">
      <PageHeader
        title="Projects"
        description="Costs and revenue for each job. Assign an entry to a project when you record it; the books and reports stay as they are."
        actions={
          options && (
            <div className="flex gap-2">
              {stockForProjects && (
                <Link href="/projects/stock" className={buttonClass({})}>
                  Stock for projects
                </Link>
              )}
              <Link href="/projects/assign" className={buttonClass({})}>
                Assign entries
              </Link>
            </div>
          )
        }
        primary={
          options && (
            <Button variant="primary" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
              New project
            </Button>
          )
        }
      />

      {projects.length === 0 ? (
        <EmptyState
          icon={FolderKanban}
          title="Start your first project"
          description="Create a project, then pick it on the expenses, purchases and sales that belong to it to see its costs, revenue and margin here."
          action={
            options && (
              <Button variant="primary" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
                New project
              </Button>
            )
          }
        />
      ) : (
        <>
          <StatStrip
            items={[
              { label: "Active projects", value: active.length },
              { label: "Revenue to date", value: formatMoney(sum("revenue")) },
              { label: "Costs to date", value: formatMoney(sum("costs")) },
              { label: "Margin so far", value: formatMoney(sum("revenue") - sum("costs")), tone: sum("revenue") - sum("costs") < 0 ? "danger" : "default" },
            ]}
          />

          <div className="flex flex-wrap items-center gap-2">
            {chip("active", "Active", active.length)}
            {chip("closed", "Closed", projects.filter((p) => p.status === "closed" && !p.archived).length)}
            {filter === "closed" && (
              <label className="ml-2 flex items-center gap-1.5 text-xs text-ink-2">
                <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
                Show archived
              </label>
            )}
          </div>

          {shown.length === 0 ? (
            <p className="rounded-lg border border-line bg-surface p-4 text-[13px] text-ink-2">{filter === "active" ? "No active projects. Open the Closed list to see finished ones." : "No closed projects."}</p>
          ) : (
            <>
              <section className="rounded-lg border border-line bg-surface p-4">
                <h2 className="mb-2 text-sm font-semibold text-ink">Timeline</h2>
                <div className="overflow-x-auto">
                  <div style={{ minWidth: `${Math.max(timeline.months.length * 70 + 180, 560)}px` }}>
                    <div className="grid grid-cols-[11rem_minmax(0,1fr)] items-end">
                      <span />
                      <div className="relative h-6 border-b border-line text-[11px] text-ink-2">
                        {timeline.months.map((m) => (
                          <span key={m.key} className="absolute top-0 truncate border-l border-line pl-1" style={{ left: `${m.leftPct}%`, width: `${m.widthPct}%` }}>
                            {m.label}
                          </span>
                        ))}
                      </div>
                    </div>
                    {shown.map((p) => {
                      const bar = barFor(p, timeline);
                      const phase = phases.get(p.id)!;
                      const used = p.figures.budgetUsed;
                      return (
                        <div key={p.id} className="grid grid-cols-[11rem_minmax(0,1fr)] items-center">
                          <Link href={`/projects/${p.id}`} className="min-w-0 pr-2 py-1.5 text-[13px] hover:underline">
                            <span className="block truncate text-ink">{p.name}</span>
                            <span className="block truncate text-[11px] text-ink-2">{used !== null ? `${Math.round(used * 100)}% of budget used` : phase.label}</span>
                          </Link>
                          <div className="relative h-9 border-b border-line">
                            {timeline.months.map((m) => (
                              <span key={m.key} className="absolute inset-y-0 border-l border-line" style={{ left: `${m.leftPct}%` }} aria-hidden="true" />
                            ))}
                            <Link
                              href={`/projects/${p.id}`}
                              aria-label={`${p.name}, ${date(p.startDate)} to ${p.endDate ? date(p.endDate) : "no end date"}`}
                              className={`absolute top-2 h-5 overflow-hidden rounded border border-line bg-surface-2 ${bar.openEnded ? "border-r-0 [mask-image:linear-gradient(to_right,black_80%,transparent)]" : ""}`}
                              style={{ left: `${bar.leftPct}%`, width: `${bar.widthPct}%` }}
                            >
                              <span className={`block h-full opacity-60 ${BAR_FILL[phase.tone]}`} style={{ width: `${Math.min(Math.max((used ?? 0) * 100, 0), 100)}%` }} />
                            </Link>
                            <span className="absolute inset-y-0 w-px bg-[var(--danger)]" style={{ left: `${timeline.todayPct}%` }} aria-hidden="true" />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <p className="mt-2 text-xs text-ink-2">The red line is today. The fill inside each bar is the share of the cost budget used. Bars come from the start and end dates of each project.</p>
              </section>

              <div className="overflow-x-auto rounded-lg border border-line bg-surface">
                <table className="w-full border-collapse text-[13px]">
                  <thead>
                    <tr className="text-left">
                      <th className={th}>Project</th>
                      <th className={th}>Customer</th>
                      <th className={th}>Dates</th>
                      <th className={`${th} text-right`}>Contract value</th>
                      <th className={`${th} text-right`}>Revenue</th>
                      <th className={`${th} text-right`}>Costs</th>
                      <th className={`${th} text-right`}>Budget used</th>
                      <th className={`${th} text-right`}>Margin</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((p) => {
                      const phase = phases.get(p.id)!;
                      const margin = p.figures.revenue - p.figures.costs;
                      const empty = p.figures.revenue === 0 && p.figures.costs === 0;
                      return (
                        <tr key={p.id} className="cursor-pointer transition-colors hover:bg-hover" onClick={() => router.push(`/projects/${p.id}`)}>
                          <td className={td}>
                            <Link href={`/projects/${p.id}`} className="font-medium text-ink hover:underline" onClick={(e) => e.stopPropagation()}>
                              {p.name}
                            </Link>{" "}
                            {phase.key !== "in_progress" && <StatusPill tone={phase.tone}>{phase.label}</StatusPill>}
                            {p.archived && <StatusPill tone="neutral">Archived</StatusPill>}
                          </td>
                          <td className={`${td} text-ink-2`}>{p.customerName ?? "–"}</td>
                          <td className={`${td} text-ink-2`}>
                            {date(p.startDate)} – {p.endDate ? date(p.endDate) : "open"}
                          </td>
                          <td className={`${td} tnum text-right`}>{p.contractValue === null ? "–" : formatMoney(p.contractValue)}</td>
                          <td className={`${td} tnum text-right`}>{empty ? "–" : formatMoney(p.figures.revenue)}</td>
                          <td className={`${td} tnum text-right`}>{empty ? "–" : formatMoney(p.figures.costs)}</td>
                          <td className={`${td} tnum text-right`}>{p.figures.budgetUsed === null ? "–" : `${Math.round(p.figures.budgetUsed * 100)}%`}</td>
                          <td className={`${td} tnum text-right ${margin < 0 ? "text-[var(--danger-text)]" : ""}`}>{empty ? "–" : formatMoney(margin)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}

      {creating && options && (
        <ProjectFormModal
          title="New project"
          projectId={null}
          initial={EMPTY_PROJECT}
          options={options}
          onClose={() => setCreating(false)}
          onSaved={(id) => {
            setCreating(false);
            router.push(`/projects/${id}`);
          }}
        />
      )}
    </div>
  );
}
