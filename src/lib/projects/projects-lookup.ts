import { eq } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
import { projectsEnabled } from "./tags";
import { buildProjectLookup, type ProjectLookup } from "./import-project";

/**
 * For an import template: the open projects to copy names from, or null when there is nothing to choose (project accounting off, or no open project), and
 * the template then has no Project column, as the forms show no Project field then.
 */
export async function templateProjects(tenantId: string): Promise<string[] | null> {
  const lookup = await loadProjectLookup(tenantId);
  if (!lookup.enabled) return null;
  const names = [...new Set([...lookup.byText.values()].filter((p) => p.status !== "closed").map((p) => p.name))].sort((a, b) => a.localeCompare(b));
  return names.length > 0 ? names : null;
}

/** The "Projects" sheet of an import template. */
export const projectsSheet = (names: string[]): string[][] => [["Open projects (copy names from here)"], ...names.map((n) => [n])];

/** Every project of the organization, for matching an import's Project column, and whether project accounting is on. */
export async function loadProjectLookup(tenantId: string): Promise<ProjectLookup> {
  const [enabled, list] = await Promise.all([
    projectsEnabled(tenantId),
    db.select({ id: projects.id, name: projects.name, code: projects.code, status: projects.status }).from(projects).where(eq(projects.tenantId, tenantId)),
  ]);
  return buildProjectLookup(enabled, list);
}
