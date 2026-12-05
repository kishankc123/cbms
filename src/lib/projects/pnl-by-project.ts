import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, journalEntries, journalLines, projects } from "@/db/schema";
import { buildPnlByProject, type PnlByProject } from "./pnl-by-project-rules";

export * from "./pnl-by-project-rules";

export async function pnlByProject(tenantId: string, from: string, to: string): Promise<PnlByProject> {
  const [lines, projectRows] = await Promise.all([
    db
      .select({ accountId: accounts.id, code: accounts.code, name: accounts.name, category: accounts.category, projectId: journalLines.projectId, net: sql<string>`coalesce(sum(${journalLines.creditAmount} - ${journalLines.debitAmount}), 0)` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(eq(journalEntries.tenantId, tenantId), inArray(accounts.category, ["income", "expense"]), gte(journalEntries.entryDate, from), lte(journalEntries.entryDate, to)))
      .groupBy(accounts.id, accounts.code, accounts.name, accounts.category, journalLines.projectId),
    db.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.tenantId, tenantId)),
  ]);
  return buildPnlByProject(
    lines.map((l) => ({ accountId: l.accountId, code: l.code, name: l.name, category: l.category as "income" | "expense", projectId: l.projectId, net: Number(l.net) })),
    new Map(projectRows.map((p) => [p.id, p.name]))
  );
}
