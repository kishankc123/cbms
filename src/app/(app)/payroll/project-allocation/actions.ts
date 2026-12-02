"use server";

import { revalidatePath } from "next/cache";
import { can, requireTenantSession } from "@/lib/session";
import { bucketOf } from "@/lib/dashboard/cash-flow-rules";
import { validateADDate } from "@/lib/calendar";
import { projectsEnabled } from "@/lib/projects/tags";
import { saveEmployeeAllocation, type Share } from "@/lib/projects/allocations";

/**
 * Saves how an employee's time is shared between projects, from the month of the date given. A salary sheet finalised from then on splits their pay by it;
 * a sheet already posted is never changed.
 */
export async function saveProjectAllocation(input: { employeeId: string; effectiveFrom: string; shares: Share[] }) {
  const session = await requireTenantSession();
  if (!can(session, "payroll", "edit") || !can(session, "projects", "view")) throw new Error("Not permitted");
  if (!(await projectsEnabled(session.tenantId))) throw new Error("Project accounting is turned off for this organization.");
  if (!validateADDate(input.effectiveFrom)) throw new Error("Choose the month the shares start from.");
  // Always from the first day of the month, in the organization's calendar.
  const start = bucketOf(input.effectiveFrom, "month", session.calendar).start;
  await saveEmployeeAllocation(session.tenantId, session.userId, input.employeeId, start, input.shares);
  revalidatePath("/payroll/project-allocation");
}
