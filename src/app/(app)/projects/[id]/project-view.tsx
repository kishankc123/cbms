"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FileSpreadsheet, Pencil, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { StatusPill } from "@/components/ui/status-pill";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useProblem } from "@/components/problem-dialog";
import { useToast } from "@/components/ui/toast";
import { formatDate, type CalendarSystem } from "@/lib/calendar";
import { formatMoney } from "@/lib/ledger/daybook-export";
import { resolveSourceLink } from "@/lib/ledger/source-link";
import type { ActivityRow, BudgetLine, ProjectCheck, ProjectFigures, ProjectRow } from "@/lib/projects/projects";
import { phaseOf } from "@/lib/projects/rules";
import { changeProjectArchived, changeProjectStatus, type ProjectFormOptions } from "../actions";
import { ProjectFormModal } from "../project-form-modal";

const th = "border-b border-line bg-app px-2.5 py-1.5 text-xs font-medium text-ink-2 whitespace-nowrap";
const td = "border-b border-line px-2.5 py-1.5 whitespace-nowrap";
const card = "rounded-lg border border-line bg-surface p-4";
const show = (n: number) => (Math.abs(n) < 0.005 ? "–" : formatMoney(n));

const SOURCE_LABEL: Record<string, string> = {
  sale: "Sale",
  sales_return: "Sales return",
  purchase: "Purchase",
  purchase_return: "Purchase return",
  expense: "Expense",
  manual: "Journal entry",
  stock_adjustment: "Stock adjustment",
  payroll: "Payroll",
  asset_depreciation: "Depreciation",
};

type Props = {
  project: ProjectRow & { budgets: { accountId: string; amount: number }[] };
  figures: ProjectFigures;
  budgetLines: BudgetLine[];
  activity: { rows: ActivityRow[]; more: boolean };
  check: { costs: ProjectCheck; revenue: ProjectCheck };
  advance: number;
  options: ProjectFormOptions | null;
  today: string;
  calendar: CalendarSystem;
  company: string;
};

export function ProjectView({ project, figures, budgetLines, activity, check, advance, options, today, calendar, company }: Props) {
  const router = useRouter();
  const ask = useConfirm();
  const toast = useToast();
  const { report, dialog } = useProblem();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const date = (iso: string) => formatDate(iso, calendar, "long");

  const phase = phaseOf({ status: project.status, startDate: project.startDate, endDate: project.endDate, budgetUsed: figures.budgetUsed }, today);
  const margin = figures.revenue - figures.costs;
  const marginPct = figures.revenue > 0.004 ? (margin / figures.revenue) * 100 : null;
  const invoicedPct = project.contractValue && project.contractValue > 0 ? Math.round((figures.revenue / project.contractValue) * 100) : null;
  const budgetTotal = budgetLines.reduce((s, l) => s + (l.budget ?? 0), 0);
  const actualTotal = budgetLines.reduce((s, l) => s + l.actual, 0);

  async function run(work: () => Promise<void>, done: string) {
    setBusy(true);
    try {
      await work();
      toast.success(done);
      router.refresh();
    } catch (e) {
      report(e instanceof Error ? e.message : "That didn't work. Try again.", null);
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus() {
    if (project.status === "active") {
      if (!(await ask(`Close ${project.name}? Nothing new can be assigned to it afterwards. What is already assigned stays, and you can open it again later.`, { confirmLabel: "Close project" }))) return;
      await run(() => changeProjectStatus(project.id, "closed"), "Project closed");
    } else {
      await run(() => changeProjectStatus(project.id, "active"), "Project is open again");
    }
  }

  async function toggleArchived() {
    if (!project.archived && !(await ask(`Archive ${project.name}? It is hidden from the Closed list until you choose to show archived projects.`, { confirmLabel: "Archive" }))) return;
    await run(() => changeProjectArchived(project.id, !project.archived), project.archived ? "Project is back in the Closed list" : "Project archived");
  }

  async function excel() {
    setBusy(true);
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.utils.book_new();
      const summary: (string | number)[][] = [
        [company],
        [`Project: ${project.name}`],
        [`${date(project.startDate)} – ${project.endDate ? date(project.endDate) : "open"}${project.customerName ? ` · ${project.customerName}` : ""}`],
        [],
        ["Contract value", project.contractValue ?? ""],
        ["Revenue to date", figures.revenue],
        ["Costs to date", figures.costs],
        ["Margin so far", margin],
        ["Customers still owe", figures.receivable],
        ["Still owed on costs", figures.payable],
        [],
        ["Costs by account", "Budget", "Actual", "Left"],
        ...budgetLines.map((l) => [`${l.code} ${l.name}`, l.budget ?? "", l.actual, l.budget === null ? "" : l.budget - l.actual]),
        ["Total", budgetTotal || "", actualTotal, budgetTotal ? budgetTotal - actualTotal : ""],
      ];
      const activitySheet: (string | number)[][] = [
        ["Date", "Type", "Reference", "Account", "Description", "Revenue", "Cost"],
        ...activity.rows.map((r) => [date(r.date), SOURCE_LABEL[r.sourceType] ?? r.sourceType, r.reference ?? "", r.account, r.text ?? "", r.revenue || "", r.cost || ""]),
      ];
      for (const [name, body, widths] of [
        ["Summary", summary, [34, 16, 16, 16]],
        ["Activity", activitySheet, [18, 18, 18, 28, 40, 16, 16]],
      ] as const) {
        const ws = XLSX.utils.aoa_to_sheet(body as (string | number)[][]);
        ws["!cols"] = widths.map((wch) => ({ wch }));
        XLSX.utils.book_append_sheet(wb, ws, name);
      }
      XLSX.writeFile(wb, `Project-${project.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "project"}.xlsx`);
    } catch {
      toast.error("Couldn't make the spreadsheet. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const checkTable = (title: string, c: ProjectCheck, totalLabel: string) => (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr>
          <th className={`${th} text-left`}>{title}</th>
          <th className={`${th} text-right`} />
        </tr>
      </thead>
      <tbody>
        <tr>
          <td className={td}>{project.name}</td>
          <td className={`${td} tnum text-right`}>{show(c.thisProject)}</td>
        </tr>
        <tr>
          <td className={td}>Other projects</td>
          <td className={`${td} tnum text-right`}>{show(c.otherProjects)}</td>
        </tr>
        <tr>
          <td className={td}>Not assigned to a project</td>
          <td className={`${td} tnum text-right`}>{show(c.notAssigned)}</td>
        </tr>
        <tr className="font-semibold">
          <td className="px-2.5 py-1.5">{totalLabel}</td>
          <td className="tnum px-2.5 py-1.5 text-right">{formatMoney(c.total)}</td>
        </tr>
      </tbody>
    </table>
  );

  return (
    <div className="space-y-4">
      <PageHeader
        back={{ href: "/projects", label: "Back to Projects" }}
        title={project.name}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusPill tone={phase.tone}>{phase.label}</StatusPill>
            {project.archived && <StatusPill tone="neutral">Archived</StatusPill>}
            <span>
              {project.customerName ? `${project.customerName} · ` : ""}
              {date(project.startDate)} – {project.endDate ? date(project.endDate) : "no end date"}
              {project.code ? ` · ${project.code}` : ""}
            </span>
          </span>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <Button size="sm" icon={<FileSpreadsheet size={14} />} loading={busy} onClick={excel}>
              Excel
            </Button>
            <Button size="sm" icon={<Printer size={14} />} onClick={() => window.print()}>
              Print
            </Button>
            {options && (
              <>
                <Button size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(true)} disabled={busy}>
                  Edit
                </Button>
                <Button size="sm" onClick={toggleStatus} disabled={busy}>
                  {project.status === "active" ? "Close project" : "Open again"}
                </Button>
                {project.status === "closed" && (
                  <Button size="sm" variant="ghost" onClick={toggleArchived} disabled={busy}>
                    {project.archived ? "Unarchive" : "Archive"}
                  </Button>
                )}
              </>
            )}
          </div>
        }
      />
      {project.description && <p className="-mt-2 text-[13px] text-ink-2">{project.description}</p>}

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <div className={card}>
          <p className="text-xs text-ink-2">Contract value</p>
          <p className="tnum text-lg font-semibold text-ink">{project.contractValue === null ? "–" : formatMoney(project.contractValue)}</p>
          <p className="text-xs text-ink-2">{invoicedPct === null ? "Not set" : `${invoicedPct}% invoiced`}</p>
        </div>
        <div className={card}>
          <p className="text-xs text-ink-2">Revenue to date</p>
          <p className="tnum text-lg font-semibold text-ink">{formatMoney(figures.revenue)}</p>
          <p className="text-xs text-ink-2">{formatMoney(figures.receivable)} not yet paid</p>
        </div>
        <div className={card}>
          <p className="text-xs text-ink-2">Costs to date</p>
          <p className="tnum text-lg font-semibold text-ink">{formatMoney(figures.costs)}</p>
          <p className="text-xs text-ink-2">{formatMoney(figures.payable)} not yet paid</p>
        </div>
        <div className={`${card} ${margin < 0 ? "border-[var(--danger-border)]" : ""}`}>
          <p className="text-xs text-ink-2">Margin so far</p>
          <p className={`tnum text-lg font-semibold ${margin < 0 ? "text-[var(--danger-text)]" : "text-ink"}`}>{formatMoney(margin)}</p>
          <p className="text-xs text-ink-2">{marginPct === null ? "No revenue yet" : `${marginPct.toFixed(1)}% of revenue`}</p>
        </div>
      </div>

      {project.customerId && (
        <p className="text-xs text-ink-2">
          {advance > 0.004 ? `${project.customerName} has paid ${formatMoney(advance)} in advance that is not yet applied to an invoice. An advance is kept for the customer, not for one project.` : `${project.customerName} has no unapplied advance.`}
        </p>
      )}

      <section className={card}>
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink">Costs by account</h2>
          {figures.budgetUsed !== null && (
            <span className="text-xs text-ink-2">
              Budget used: {formatMoney(figures.costs)} of {formatMoney(figures.budgetTotal)} · {(figures.budgetUsed * 100).toFixed(1)}%
            </span>
          )}
        </div>
        {figures.budgetUsed !== null && (
          <div className="mb-3 h-2 overflow-hidden rounded bg-surface-2" aria-hidden="true">
            <div className={`h-full rounded ${figures.budgetUsed >= 1 ? "bg-[var(--danger)]" : figures.budgetUsed >= 0.85 ? "bg-[var(--warning)]" : "bg-accent"}`} style={{ width: `${Math.min(figures.budgetUsed * 100, 100)}%` }} />
          </div>
        )}
        {budgetLines.length === 0 ? (
          <p className="text-[13px] text-ink-2">No costs are assigned to this project yet, and no budget is set. Pick the project when you record an expense or purchase.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  <th className={`${th} text-left`}>Account</th>
                  <th className={`${th} text-right`}>Budget</th>
                  <th className={`${th} text-right`}>Actual</th>
                  <th className={`${th} text-right`}>Left</th>
                </tr>
              </thead>
              <tbody>
                {budgetLines.map((l) => (
                  <tr key={l.accountId}>
                    <td className={td}>
                      {l.code} {l.name}
                    </td>
                    <td className={`${td} tnum text-right`}>{l.budget === null ? "–" : formatMoney(l.budget)}</td>
                    <td className={`${td} tnum text-right`}>{show(l.actual)}</td>
                    <td className={`${td} tnum text-right ${l.budget !== null && l.budget - l.actual < 0 ? "text-[var(--danger-text)]" : ""}`}>{l.budget === null ? "–" : formatMoney(l.budget - l.actual)}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td className="px-2.5 py-1.5">Total</td>
                  <td className="tnum px-2.5 py-1.5 text-right">{budgetTotal > 0 ? formatMoney(budgetTotal) : "–"}</td>
                  <td className="tnum px-2.5 py-1.5 text-right">{formatMoney(actualTotal)}</td>
                  <td className="tnum px-2.5 py-1.5 text-right">{budgetTotal > 0 ? formatMoney(budgetTotal - actualTotal) : "–"}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={card}>
        <h2 className="mb-2 text-sm font-semibold text-ink">Activity</h2>
        {activity.rows.length === 0 ? (
          <p className="text-[13px] text-ink-2">Nothing is assigned to this project yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  <th className={`${th} text-left`}>Date</th>
                  <th className={`${th} text-left`}>Type</th>
                  <th className={`${th} text-left`}>Reference</th>
                  <th className={`${th} text-left`}>Account</th>
                  <th className={`${th} text-left`}>Description</th>
                  <th className={`${th} text-right`}>Revenue</th>
                  <th className={`${th} text-right`}>Cost</th>
                </tr>
              </thead>
              <tbody>
                {activity.rows.map((r, i) => {
                  const link = resolveSourceLink(r.sourceType);
                  return (
                    <tr key={`${r.entryId}:${i}`}>
                      <td className={td}>{formatDate(r.date, calendar, "short")}</td>
                      <td className={td}>
                        {link ? (
                          <Link href={link.href} className="text-accent-text hover:underline" title={link.label}>
                            {SOURCE_LABEL[r.sourceType] ?? r.sourceType}
                          </Link>
                        ) : (
                          (SOURCE_LABEL[r.sourceType] ?? r.sourceType)
                        )}
                      </td>
                      <td className={td}>{r.reference ?? "–"}</td>
                      <td className={td}>{r.account}</td>
                      <td className="max-w-72 truncate border-b border-line px-2.5 py-1.5 text-ink-2" title={r.text ?? ""}>
                        {r.text ?? ""}
                      </td>
                      <td className={`${td} tnum text-right`}>{r.revenue ? formatMoney(r.revenue) : ""}</td>
                      <td className={`${td} tnum text-right`}>{r.cost ? formatMoney(r.cost) : ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {activity.more && <p className="mt-2 text-xs text-ink-2">Showing the latest {activity.rows.length} lines. The Excel file holds the same lines.</p>}
      </section>

      <section className={card}>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-ink">Check against the Profit &amp; Loss</h2>
          <StatusPill tone={check.costs.matches && check.revenue.matches ? "success" : "critical"}>{check.costs.matches && check.revenue.matches ? "Matches the books" : "Doesn't match the books"}</StatusPill>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {checkTable("Costs", check.costs, "Total expenses in the Profit & Loss")}
          {checkTable("Revenue", check.revenue, "Total income in the Profit & Loss")}
        </div>
        <p className="mt-2 text-xs text-ink-2">Every cost and every sale is either assigned to a project or not, so the parts always add up to the books. All dates are included.</p>
      </section>

      {editing && options && (
        <ProjectFormModal
          title="Edit project"
          projectId={project.id}
          initial={{
            name: project.name,
            code: project.code ?? "",
            customerId: project.customerId ?? "",
            description: project.description ?? "",
            startDate: project.startDate,
            endDate: project.endDate ?? "",
            contractValue: project.contractValue === null ? "" : String(project.contractValue),
            budgets: project.budgets.map((b) => ({ accountId: b.accountId, amount: String(b.amount) })),
          }}
          options={options}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            toast.success("Project saved");
            router.refresh();
          }}
        />
      )}
      {dialog}
    </div>
  );
}
