import { resolveProjectTag } from "./tags";

// A bill or an invoice whose lines can each go to a project of their own. A line with none follows the document's project.

type WithProject = { projectId?: string | null };

/** The project each line is posted to: its own, else the document's. */
export const effectiveProjects = (lines: WithProject[], docProjectId: string | null): (string | null)[] => lines.map((l) => l.projectId || docProjectId || null);

/** The positions of the lines on each project, in the order the projects first appear. */
export function groupByProject(effective: (string | null)[]): Map<string | null, number[]> {
  const groups = new Map<string | null, number[]>();
  effective.forEach((p, i) => groups.set(p, [...(groups.get(p) ?? []), i]));
  return groups;
}

/** Checks the project each line names (this organization's, open unless the document already had a line on it, and project accounting on). */
export async function resolveLineProjects(tenantId: string, lines: WithProject[], before: WithProject[] = []) {
  const had = new Set(before.map((l) => l.projectId).filter((p): p is string => Boolean(p)));
  for (const id of new Set(lines.map((l) => l.projectId).filter((p): p is string => Boolean(p)))) await resolveProjectTag(tenantId, id, had.has(id) ? id : undefined);
}

/** What share of a document's amount belongs to each project (null: none), from its lines' taxable amounts. Used to share what is still unpaid. */
export function shareByProject(lines: { rate: number; quantity: number; discount?: number; unitPrice?: number; projectId?: string | null }[], docProjectId: string | null): Map<string | null, number> {
  const amounts = lines.map((l) => Math.max((l.unitPrice ?? l.rate) * l.quantity - (l.discount ?? 0), 0));
  const total = amounts.reduce((s, a) => s + a, 0);
  const shares = new Map<string | null, number>();
  if (lines.length === 0 || !(total > 0)) return new Map([[docProjectId, 1]]);
  effectiveProjects(lines, docProjectId).forEach((p, i) => shares.set(p, (shares.get(p) ?? 0) + amounts[i] / total));
  return shares;
}
