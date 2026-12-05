import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { journalEntries, journalLines, projects } from "@/db/schema";

export type ProjectsSwitchSummary = { active: number; closed: number; taggedEntries: number };

/** What turning project accounting off leaves behind: the projects, and how many entries are assigned to them (an undone entry and its undo are not counted). */
export async function projectsSwitchSummary(tenantId: string): Promise<ProjectsSwitchSummary> {
  const [counts, tagged] = await Promise.all([
    db.select({ status: projects.status, n: sql<number>`count(*)::int` }).from(projects).where(eq(projects.tenantId, tenantId)).groupBy(projects.status),
    db
      .select({ n: sql<number>`count(distinct ${journalEntries.id})::int` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.journalEntryId))
      .where(and(eq(journalEntries.tenantId, tenantId), isNotNull(journalLines.projectId), eq(journalEntries.isReversed, false), isNull(journalEntries.reversalOfId))),
  ]);
  const n = (status: string) => counts.find((c) => c.status === status)?.n ?? 0;
  return { active: n("active"), closed: n("closed"), taggedEntries: tagged[0]?.n ?? 0 };
}
