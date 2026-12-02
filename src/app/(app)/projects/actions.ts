"use server";

import { revalidatePath } from "next/cache";
import { and, asc, eq, or } from "drizzle-orm";
import { db } from "@/db";
import { customers, projects } from "@/db/schema";
import { can, requireTenantSession } from "@/lib/session";
import { projectsEnabled } from "@/lib/projects/tags";
import { budgetAccountOptions, createProject, setProjectArchived, setProjectStatus, updateProject } from "@/lib/projects/projects";
import type { ProjectInput, ProjectStatus } from "@/lib/projects/rules";

const OFF = "Project accounting is turned off for this organization.";

function refresh(projectId?: string) {
  revalidatePath("/projects");
  if (projectId) revalidatePath(`/projects/${projectId}`);
  revalidatePath("/dashboard");
}

/**
 * The projects an entry can be assigned to: the active ones, plus the one it already has (even if closed). Empty when project accounting is off or the person
 * may not see projects, which is what keeps the Project field off every form for them.
 */
export async function getProjectChoices(currentProjectId?: string | null) {
  const session = await requireTenantSession();
  if (!can(session, "projects", "view")) return [];
  if (!(await projectsEnabled(session.tenantId))) return [];
  const rows = await db
    .select({ id: projects.id, name: projects.name, status: projects.status })
    .from(projects)
    .where(and(eq(projects.tenantId, session.tenantId), currentProjectId ? or(eq(projects.status, "active"), eq(projects.id, currentProjectId)) : eq(projects.status, "active")))
    .orderBy(asc(projects.name));
  return rows.map((r) => ({ id: r.id, name: r.name, closed: r.status === "closed" }));
}

/** What the project form offers: the customers, and the expense accounts a budget can be set on. */
export async function getProjectFormOptions() {
  const session = await requireTenantSession();
  if (!can(session, "projects", "view")) throw new Error("Not permitted");
  if (!(await projectsEnabled(session.tenantId))) throw new Error(OFF);
  const [customerList, accountList] = await Promise.all([
    db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.tenantId, session.tenantId)).orderBy(asc(customers.name)),
    budgetAccountOptions(session.tenantId),
  ]);
  return { customers: customerList, accounts: accountList };
}
export type ProjectFormOptions = Awaited<ReturnType<typeof getProjectFormOptions>>;

/** Creates a project, or saves the changes to one. */
export async function saveProject(projectId: string | null, input: ProjectInput): Promise<{ id: string }> {
  const session = await requireTenantSession();
  if (!can(session, "projects", projectId ? "edit" : "create")) throw new Error("Not permitted");
  if (!(await projectsEnabled(session.tenantId))) throw new Error(OFF);
  if (projectId) {
    await updateProject(session.tenantId, session.userId, projectId, input);
    refresh(projectId);
    return { id: projectId };
  }
  const created = await createProject(session.tenantId, session.userId, input);
  refresh();
  return created;
}

/** Closes a project, or opens a closed one again. */
export async function changeProjectStatus(projectId: string, status: ProjectStatus) {
  const session = await requireTenantSession();
  if (!can(session, "projects", "edit")) throw new Error("Not permitted");
  if (!(await projectsEnabled(session.tenantId))) throw new Error(OFF);
  if (status !== "active" && status !== "closed") throw new Error("Unknown project status.");
  await setProjectStatus(session.tenantId, session.userId, projectId, status);
  refresh(projectId);
}

/** Hides a closed project from the default lists, or brings it back. */
export async function changeProjectArchived(projectId: string, archived: boolean) {
  const session = await requireTenantSession();
  if (!can(session, "projects", "edit")) throw new Error("Not permitted");
  if (!(await projectsEnabled(session.tenantId))) throw new Error(OFF);
  await setProjectArchived(session.tenantId, session.userId, projectId, Boolean(archived));
  refresh(projectId);
}
