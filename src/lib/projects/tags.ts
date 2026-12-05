import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { accounts, projectSettings, projects } from "@/db/schema";

// Project accounting rules shared by every place that records cost or revenue: whether the organization uses it, which project a document may be
// assigned to, and which ledger lines carry the tag.

/** Whether this organization has turned project accounting on. Off until an Owner or Administrator turns it on. */
export async function projectsEnabled(tenantId: string): Promise<boolean> {
  const [row] = await db.select({ enabled: projectSettings.enabled }).from(projectSettings).where(eq(projectSettings.tenantId, tenantId)).limit(1);
  return Boolean(row?.enabled);
}

/**
 * The project a document is saved with. `requested` is what the form sent: undefined means the form said nothing (the document keeps what it has),
 * null means "no project", an id means that project.
 *  - With project accounting off, nothing can be assigned, but a document already assigned keeps its project when it is edited, so the project's totals stay right.
 *  - A closed project takes no new documents; a document already assigned to it keeps it when edited.
 */
export async function resolveProjectTag(tenantId: string, requested: string | null | undefined, existing?: string | null): Promise<string | null> {
  if (requested === undefined) return existing ?? null;
  if (!(await projectsEnabled(tenantId))) {
    if (requested && requested !== existing) throw new Error("Project accounting is turned off for this organization. Turn it on in Settings > General first.");
    return existing ?? null;
  }
  if (!requested) return null;
  if (requested === existing) return requested;
  const [project] = await db.select({ name: projects.name, status: projects.status }).from(projects).where(and(eq(projects.id, requested), eq(projects.tenantId, tenantId))).limit(1);
  if (!project) throw new Error("That project wasn't found.");
  if (project.status === "closed") throw new Error(`${project.name} is closed. Choose another project, or reopen it first.`);
  return requested;
}

export type TaggableLine = { accountId: string; projectId?: string | null };

/**
 * The project of each line of an entry, in order. `entryProjectId` is the entry's own project: it goes on every income and expense line (the cost and the
 * revenue); the other lines (money, what is owed, VAT) never carry one. A line may name its own project instead (manual journal entries), and then it must
 * be an income or expense line too. Every project must belong to the organization.
 */
export async function tagLines(tenantId: string, lines: TaggableLine[], entryProjectId?: string | null): Promise<(string | null)[]> {
  const wanted = new Set<string>();
  if (entryProjectId) wanted.add(entryProjectId);
  for (const l of lines) if (l.projectId) wanted.add(l.projectId);
  if (wanted.size === 0) return lines.map(() => null);

  const found = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.tenantId, tenantId), inArray(projects.id, [...wanted])));
  if (found.length !== wanted.size) throw new Error("An entry refers to a project that isn't in this organization");
  const categories = new Map(
    (await db.select({ id: accounts.id, category: accounts.category }).from(accounts).where(and(eq(accounts.tenantId, tenantId), inArray(accounts.id, [...new Set(lines.map((l) => l.accountId))])))).map((a) => [a.id, a.category])
  );
  const isCostOrRevenue = (accountId: string) => categories.get(accountId) === "income" || categories.get(accountId) === "expense";

  return lines.map((l) => {
    if (l.projectId !== undefined && l.projectId !== null) {
      if (!isCostOrRevenue(l.accountId)) throw new Error("A project can only be assigned to an income or expense line.");
      return l.projectId;
    }
    if (l.projectId === null) return null;
    return entryProjectId && isCostOrRevenue(l.accountId) ? entryProjectId : null;
  });
}
