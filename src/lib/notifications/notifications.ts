import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import { db } from "@/db";
import { accountRoles, bankStatementLines, journalEntries, journalLines, notificationStates, payrollRuns, tenants } from "@/db/schema";
import { addDays } from "@/lib/calendar";
import { DUE_SOON_DAYS } from "@/lib/compliance/engine/status";
import { complianceSummary, needsAttention, type NeedsAttentionItem } from "@/lib/dashboard/aggregates";
import { payrollPeriodLabel } from "@/lib/payroll/period-label";
import { currentTaxYearFor, reviewItems } from "@/lib/tax-depreciation/reports";
import { projectsEnabled } from "@/lib/projects/tags";
import { listProjects, projectFigures } from "@/lib/projects/projects";
import { plural, type Notif, type NotifGroup, type NotifState, type StateAction } from "./notification-rules";

export * from "./notification-rules";

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: string | number | null | undefined) => Number(v ?? 0);
const daysSince = (from: string | null, today: string) => (from ? Math.max(0, Math.round((new Date(today + "T00:00:00Z").getTime() - new Date(from + "T00:00:00Z").getTime()) / 86_400_000)) : null);

// Where each of the dashboard's Needs attention items belongs in the bell, and where Open takes the person.
const ATTENTION: Record<NeedsAttentionItem["id"], { group: NotifGroup; href: string }> = {
  trial_balance: { group: "alert", href: "/reports/trial-balance" },
  draft_invoices: { group: "verify", href: "/sales" },
  draft_bills: { group: "verify", href: "/purchases" },
  details_pending: { group: "verify", href: "/purchases/stockable" },
  negative_stock: { group: "alert", href: "/inventory/items" },
  overdue_receivables: { group: "alert", href: "/reports/receivable-ageing" },
  cheques_due: { group: "due", href: "/payments/cheques" },
  received_cheques_ready: { group: "verify", href: "/payments/cheques-received" },
};

/**
 * Everything that needs a person's attention, worked out live from the books. \`allowed\` says which kinds the person may see (by module permission), and
 * nothing is queried for a kind they may not: the bell never reveals a figure the screen behind it would refuse. One entry per kind of notification.
 */
export async function loadNotifications(tenantId: string, today: string, allowed: (key: string) => boolean): Promise<Notif[]> {
  const out: Notif[] = [];
  const tasks: Promise<void>[] = [];

  // The same checks the Overview's Needs attention list makes.
  if (Object.keys(ATTENTION).some(allowed)) {
    tasks.push(
      needsAttention(tenantId, today).then((items) => {
        for (const it of items) {
          if (!allowed(it.id)) continue;
          const meta = ATTENTION[it.id];
          out.push({ key: it.id, group: meta.group, severity: it.severity === "critical" ? "critical" : "action", title: it.label, detail: it.detail, href: meta.href, count: it.count ?? 1, amount: it.amount ?? null, sinceDays: null });
        }
      })
    );
  }

  // The books start date is set once, with the opening balances: until it is, reports and posting have no date to start from.
  if (allowed("books_start_unset")) {
    tasks.push(
      db
        .select({ date: tenants.openingBalanceDate })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1)
        .then(([t]) => {
          if (!t || t.date) return;
          out.push({
            key: "books_start_unset",
            group: "alert",
            severity: "action",
            title: "Set your books start date",
            detail: "It is the day your books begin. Opening balances are posted on it, nothing can be dated before it, and reports start from it.",
            href: "/settings/opening-balances",
            count: 1,
            amount: null,
            sinceDays: null,
          });
        })
    );
  }

  // Bank statement lines that no one has matched yet (or that have a suggestion waiting for a yes).
  if (allowed("bank_unmatched")) {
    tasks.push(
      db
        .select({ count: sql<string>`count(*)`, oldest: sql<string>`min(${bankStatementLines.transactionDate})`, amount: sql<string>`coalesce(sum(abs(${bankStatementLines.amount})), 0)` })
        .from(bankStatementLines)
        .where(and(eq(bankStatementLines.tenantId, tenantId), inArray(bankStatementLines.matchStatus, ["unmatched", "suggested"])))
        .then(([r]) => {
          const n = Number(r?.count ?? 0);
          if (n > 0) out.push({ key: "bank_unmatched", group: "verify", severity: "action", title: `${plural(n, "bank statement line", "bank statement lines")} not matched`, detail: `The oldest is from ${r.oldest}.`, href: "/bank-reconciliation", count: n, amount: round2(num(r.amount)), sinceDays: daysSince(r.oldest, today) });
        })
    );
  }

  // Payroll runs that were made but not finalized: nothing is posted for them yet.
  if (allowed("payroll_runs")) {
    tasks.push(
      db
        .select()
        .from(payrollRuns)
        .where(and(eq(payrollRuns.tenantId, tenantId), eq(payrollRuns.status, "approved")))
        .orderBy(desc(payrollRuns.periodStart))
        .then((runs) => {
          if (runs.length === 0) return;
          const oldest = runs.reduce((m, r) => (r.periodEnd < m ? r.periodEnd : m), runs[0].periodEnd);
          const one = runs.length === 1 ? runs[0] : null;
          out.push({
            key: "payroll_runs",
            group: "verify",
            severity: "action",
            title: one ? `Payroll for ${payrollPeriodLabel(one)} is approved, not finalized` : `${runs.length} payroll runs are approved, not finalized`,
            detail: "Finalize it to post the salary and the contributions.",
            href: one ? `/payroll/salary-sheet/${one.id}` : "/payroll/salary-sheet",
            count: runs.length,
            amount: null,
            sinceDays: daysSince(oldest, today),
          });
        })
    );
  }

  // What payroll owes the retirement funds (SSF, PF, CIT, gratuity), from the accounts payroll credits.
  if (allowed("contributions_owed")) {
    tasks.push(
      (async () => {
        const accounts = await db.select({ id: accountRoles.accountId }).from(accountRoles).where(and(eq(accountRoles.tenantId, tenantId), like(accountRoles.roleKey, "payroll_retirement:%")));
        if (accounts.length === 0) return;
        const [row] = await db
          .select({ owed: sql<string>`coalesce(sum(${journalLines.creditAmount} - ${journalLines.debitAmount}), 0)` })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
          .where(and(eq(journalEntries.tenantId, tenantId), inArray(journalLines.accountId, accounts.map((a) => a.id))));
        const owed = round2(num(row?.owed));
        if (owed > 0.004) out.push({ key: "contributions_owed", group: "due", severity: "action", title: "Retirement contributions are owed", detail: "Pay SSF, PF and CIT from Contributions.", href: "/payroll/contributions", count: 1, amount: owed, sinceDays: null });
      })()
    );
  }

  // Compliance items that are past their date, and those coming up.
  if (allowed("compliance_overdue") || allowed("compliance_due")) {
    tasks.push(
      complianceSummary(tenantId, today).then((s) => {
        if (s.overdue > 0 && allowed("compliance_overdue")) out.push({ key: "compliance_overdue", group: "alert", severity: "critical", title: `${plural(s.overdue, "compliance item is", "compliance items are")} overdue`, detail: "Past the due date and not filed or paid.", href: "/dashboard/compliance", count: s.overdue, amount: null, sinceDays: null });
        if (s.dueSoon > 0 && allowed("compliance_due")) out.push({ key: "compliance_due", group: "due", severity: "action", title: `${plural(s.dueSoon, "compliance item is", "compliance items are")} due in the next ${DUE_SOON_DAYS} days`, detail: "See the compliance calendar for which ones.", href: "/dashboard/compliance", count: s.dueSoon, amount: null, sinceDays: null });
      })
    );
  }

  // Tax depreciation decisions waiting: unclear asset classes, flagged assets, unconfirmed concessions, missing periods of use.
  if (allowed("tax_depreciation_review")) {
    tasks.push(
      (async () => {
        const year = await currentTaxYearFor(tenantId, today);
        if (year === null) return;
        const items = await reviewItems(tenantId, year);
        if (items.length > 0) out.push({ key: "tax_depreciation_review", group: "verify", severity: "info", title: `${plural(items.length, "tax depreciation item needs", "tax depreciation items need")} a decision`, detail: "Asset classes, concessions or periods of use to confirm.", href: "/assets/tax-depreciation", count: items.length, amount: null, sinceDays: null });
      })()
    );
  }

  // Projects over their cost budget, and projects past their end date that are still open (only for an organization that uses projects).
  if (allowed("projects_over_budget") || allowed("projects_past_end")) {
    tasks.push(
      (async () => {
        if (!(await projectsEnabled(tenantId))) return;
        const active = (await listProjects(tenantId)).filter((p) => p.status === "active");
        if (active.length === 0) return;
        const names = (list: { name: string }[]) => (list.length > 3 ? `${list.slice(0, 3).map((p) => p.name).join(", ")} and ${list.length - 3} more` : list.map((p) => p.name).join(", "));
        if (allowed("projects_over_budget")) {
          const figures = await projectFigures(tenantId, active.map((p) => p.id));
          const over = active.filter((p) => (figures.get(p.id)?.budgetUsed ?? 0) >= 1);
          if (over.length > 0) out.push({ key: "projects_over_budget", group: "alert", severity: "action", title: `${plural(over.length, "project is", "projects are")} over budget`, detail: names(over), href: "/projects", count: over.length, amount: null, sinceDays: null });
        }
        if (allowed("projects_past_end")) {
          const late = active.filter((p) => p.endDate && p.endDate < today);
          if (late.length > 0) out.push({ key: "projects_past_end", group: "verify", severity: "info", title: `${plural(late.length, "project is", "projects are")} past the end date and still open`, detail: `${names(late)}. Close it, or move its end date.`, href: "/projects", count: late.length, amount: null, sinceDays: daysSince(late.reduce((m, p) => (p.endDate! < m ? p.endDate! : m), late[0].endDate!), today) });
        }
      })()
    );
  }

  await Promise.all(tasks);
  return out;
}

/** This person's choices, for the notifications of one organization. */
export async function loadStates(tenantId: string, userId: string): Promise<NotifState[]> {
  const rows = await db.select().from(notificationStates).where(and(eq(notificationStates.tenantId, tenantId), eq(notificationStates.userId, userId)));
  return rows.map((r) => ({ key: r.key, state: r.state === "snoozed" ? "snoozed" : "seen", snoozedUntil: r.snoozedUntil, countAt: r.countAt }));
}

/** Records (or clears) one person's choice about one kind of notification, remembering how many things were behind it. */
export async function saveState(tenantId: string, userId: string, key: string, action: StateAction, count: number, today: string) {
  if (action === "unseen") {
    await db.delete(notificationStates).where(and(eq(notificationStates.tenantId, tenantId), eq(notificationStates.userId, userId), eq(notificationStates.key, key)));
    return;
  }
  const state = action === "seen" ? "seen" : "snoozed";
  const snoozedUntil = action === "snooze1" ? addDays(today, 1) : action === "snooze7" ? addDays(today, 7) : null;
  const countAt = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : null;
  await db
    .insert(notificationStates)
    .values({ tenantId, userId, key, state, snoozedUntil, countAt })
    .onConflictDoUpdate({ target: [notificationStates.tenantId, notificationStates.userId, notificationStates.key], set: { state, snoozedUntil, countAt, updatedAt: new Date() } });
}
