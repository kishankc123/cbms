"use server";

import { revalidatePath } from "next/cache";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import { customers, projects } from "@/db/schema";
import { can, requireTenantSession } from "@/lib/session";
import { projectsEnabled } from "@/lib/projects/tags";
import { budgetAccountOptions, createProject, setProjectArchived, setProjectStatus, updateProject } from "@/lib/projects/projects";
import type { ProjectInput, ProjectStatus } from "@/lib/projects/rules";
import { listAssignable, moveDocumentToProject, type AssignFilters, type MovableKind } from "@/lib/projects/move";
import { budgetWarnings, type BudgetAddition } from "@/lib/projects/budget-warnings";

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
export async function getProjectChoices(current?: string | string[] | null) {
  const session = await requireTenantSession();
  if (!can(session, "projects", "view")) return [];
  if (!(await projectsEnabled(session.tenantId))) return [];
  const keep = (Array.isArray(current) ? current : current ? [current] : []).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  const rows = await db
    .select({ id: projects.id, name: projects.name, status: projects.status })
    .from(projects)
    .where(and(eq(projects.tenantId, session.tenantId), keep.length > 0 ? or(eq(projects.status, "active"), inArray(projects.id, keep)) : eq(projects.status, "active")))
    .orderBy(asc(projects.name));
  return rows.map((r) => ({ id: r.id, name: r.name, closed: r.status === "closed" }));
}

/**
 * What saving an entry would do to project budgets, in sentences, for the form to ask about before it saves. Empty when nothing goes over, or when projects are
 * off. A failure here never stops a save: the form carries on without the question.
 */
export async function checkProjectBudget(input: { items: BudgetAddition[]; excludeSourceId?: string | null }): Promise<string[]> {
  const session = await requireTenantSession();
  if (!can(session, "projects", "view")) return [];
  if (!(await projectsEnabled(session.tenantId))) return [];
  return budgetWarnings(session.tenantId, input.items.slice(0, 200), input.excludeSourceId ?? null);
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

const KIND_MODULE: Record<MovableKind, string> = { expense: "expenses", purchase_bill: "purchases", sales_invoice: "sales" };

/** The documents the Assign entries screen offers, by the filters it was given. */
export async function listAssignableEntries(filters: AssignFilters) {
  const session = await requireTenantSession();
  if (!can(session, "projects", "edit")) throw new Error("Not permitted");
  if (!(await projectsEnabled(session.tenantId))) throw new Error(OFF);
  const kinds: MovableKind[] = ["expense", "purchase_bill", "sales_invoice"];
  const kind = kinds.includes(filters.kind as MovableKind) ? filters.kind : "all";
  return listAssignable(session.tenantId, { kind, show: String(filters.show || "none"), search: String(filters.search ?? ""), from: filters.from || null, to: filters.to || null });
}

/**
 * Assigns documents to a project, or moves them to another (null takes them off every project). Each one is moved on its own: those that can't be (a closed
 * period, a split document, a reconciliation lock) are listed with the reason, and the rest are done.
 */
export async function assignEntriesToProject(input: { items: { kind: MovableKind; id: string; /** The number shown to the person, for the list of those that failed. */ label?: string }[]; projectId: string | null; reason?: string }) {
  const session = await requireTenantSession();
  if (!can(session, "projects", "edit")) throw new Error("Not permitted");
  if (!(await projectsEnabled(session.tenantId))) throw new Error(OFF);
  if (input.items.length === 0) throw new Error("Select at least one entry.");
  if (input.items.length > 100) throw new Error("Move at most 100 entries at a time.");
  let moved = 0;
  let unchanged = 0;
  const failed: { number: string; reason: string }[] = [];
  for (const item of input.items) {
    const moduleName = KIND_MODULE[item.kind];
    if (!moduleName) {
      failed.push({ number: item.label ?? "?", reason: "Unknown kind of entry." });
      continue;
    }
    if (!can(session, moduleName, "edit")) {
      failed.push({ number: item.label ?? item.id.slice(0, 8), reason: `Your role can't edit ${moduleName}.` });
      continue;
    }
    try {
      const r = await moveDocumentToProject(session.tenantId, session.userId, item.kind, item.id, input.projectId || null, input.reason);
      if (r.moved) moved++;
      else unchanged++;
    } catch (e) {
      failed.push({ number: item.label ?? item.id.slice(0, 8), reason: e instanceof Error ? e.message : "Could not be moved." });
    }
  }
  revalidatePath("/projects");
  revalidatePath("/expenses");
  revalidatePath("/purchases");
  revalidatePath("/sales");
  revalidatePath("/journal");
  return { moved, unchanged, failed };
}
