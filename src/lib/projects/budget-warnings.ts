import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, journalEntries, journalLines, projectBudgets, projects } from "@/db/schema";

export type BudgetAddition = { projectId: string; accountId: string; /** What the entry adds to the project's cost on that account (without VAT you claim back). */ amount: number };

const round2 = (n: number) => Math.round(n * 100) / 100;
const show = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (a: number, b: number) => Math.round((a / b) * 100);

/**
 * What saving an entry would do to project budgets: one sentence for each budget line (and each project's total budget) that the new cost takes past 100%. It only
 * says so; saving is never blocked. `excludeSourceId` leaves out what the entry being edited already has on the project, so an edit isn't counted twice.
 */
export async function budgetWarnings(tenantId: string, additions: BudgetAddition[], excludeSourceId?: string | null): Promise<string[]> {
  const real = additions.filter((a) => a.projectId && a.amount > 0.004);
  if (real.length === 0) return [];
  const ids = [...new Set(real.map((a) => a.projectId))];
  const [names, budgets, actuals] = await Promise.all([
    db.select({ id: projects.id, name: projects.name }).from(projects).where(and(eq(projects.tenantId, tenantId), inArray(projects.id, ids))),
    db
      .select({ projectId: projectBudgets.projectId, accountId: projectBudgets.accountId, amount: projectBudgets.amount, name: accounts.name })
      .from(projectBudgets)
      .innerJoin(accounts, eq(accounts.id, projectBudgets.accountId))
      .where(and(eq(projectBudgets.tenantId, tenantId), inArray(projectBudgets.projectId, ids))),
    db
      .select({ projectId: journalLines.projectId, accountId: journalLines.accountId, net: sql<string>`coalesce(sum(${journalLines.debitAmount} - ${journalLines.creditAmount}), 0)` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(eq(journalEntries.tenantId, tenantId), inArray(journalLines.projectId, ids), eq(accounts.category, "expense"), excludeSourceId ? or(isNull(journalEntries.sourceId), ne(journalEntries.sourceId, excludeSourceId)) : undefined))
      .groupBy(journalLines.projectId, journalLines.accountId),
  ]);

  const out: string[] = [];
  for (const id of ids) {
    const mine = real.filter((a) => a.projectId === id);
    const name = names.find((n) => n.id === id)?.name ?? "The project";
    const lines = budgets.filter((b) => b.projectId === id);
    const spent = (accountId: string) => round2(Number(actuals.find((a) => a.projectId === id && a.accountId === accountId)?.net ?? 0));
    for (const b of lines) {
      const add = round2(mine.filter((a) => a.accountId === b.accountId).reduce((s, a) => s + a.amount, 0));
      if (add <= 0) continue;
      const after = round2(spent(b.accountId) + add);
      const budget = Number(b.amount);
      if (after > budget + 0.004) out.push(`This takes ${name} to ${pct(after, budget)}% of its ${b.name} budget (${show(after)} of ${show(budget)}).`);
    }
    const total = round2(lines.reduce((s, b) => s + Number(b.amount), 0));
    if (total > 0) {
      const before = round2(actuals.filter((a) => a.projectId === id).reduce((s, a) => s + Number(a.net), 0));
      const after = round2(before + mine.reduce((s, a) => s + a.amount, 0));
      if (after > total + 0.004) out.push(`This takes ${name} to ${pct(after, total)}% of its total cost budget (${show(after)} of ${show(total)}).`);
    }
  }
  return out;
}
