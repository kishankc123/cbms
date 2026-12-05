"use server";

import { revalidatePath } from "next/cache";
import { can, requireTenantSession } from "@/lib/session";
import { projectsEnabled } from "@/lib/projects/tags";
import { postStockIssue, voidStockIssue, type StockIssueInput } from "@/lib/projects/stock-issues";

const OFF = "Project accounting is turned off for this organization.";

function refresh() {
  for (const p of ["/projects", "/projects/stock", "/inventory/items", "/inventory/stock", "/journal", "/dashboard", "/reports/profit-and-loss"]) revalidatePath(p);
}

/** Takes stock out of the store for a project, or puts unused stock back. */
export async function recordStockForProject(input: StockIssueInput) {
  const session = await requireTenantSession();
  if (!can(session, "projects", "edit") || !can(session, "inventory", "edit")) throw new Error("Not permitted");
  if (!(await projectsEnabled(session.tenantId))) throw new Error(OFF);
  const r = await postStockIssue(session.tenantId, session.userId, input);
  refresh();
  return r;
}

/** Cancels an issue or a return of stock. */
export async function voidStockForProject(id: string, reason: string) {
  const session = await requireTenantSession();
  if (!can(session, "projects", "edit") || !can(session, "inventory", "edit")) throw new Error("Not permitted");
  if (!(await projectsEnabled(session.tenantId))) throw new Error(OFF);
  await voidStockIssue(session.tenantId, session.userId, id, reason.trim());
  refresh();
}
