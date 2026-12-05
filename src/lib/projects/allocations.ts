import { and, asc, eq, inArray, lte } from "drizzle-orm";
import { db } from "@/db";
import { employeeProjectAllocations, employees, projects } from "@/db/schema";
import { logAuditEvent } from "@/lib/audit";
import { validateADDate } from "@/lib/calendar";
import { projectsEnabled } from "./tags";

// How an employee's time is shared between projects. The sets are dated: the latest one that has started applies to a salary sheet, and a sheet already
// posted is never changed by a later set. Shares add up to at most 100; what is left is company overhead.

export * from "./allocation-rules";
import { type EmployeeAllocationRow, type Share } from "./allocation-rules";
import { setInForce, sharesProblem } from "./allocation-rules";

/** The shares in force on `day` for each of these employees (empty when project accounting is off, or an employee has none). */
export async function sharesForEmployees(tenantId: string, employeeIds: string[], day: string): Promise<Map<string, Share[]>> {
  const out = new Map<string, Share[]>();
  if (employeeIds.length === 0 || !(await projectsEnabled(tenantId))) return out;
  const rows = await db
    .select({ employeeId: employeeProjectAllocations.employeeId, projectId: employeeProjectAllocations.projectId, percent: employeeProjectAllocations.percent, effectiveFrom: employeeProjectAllocations.effectiveFrom })
    .from(employeeProjectAllocations)
    .where(and(eq(employeeProjectAllocations.tenantId, tenantId), inArray(employeeProjectAllocations.employeeId, employeeIds), lte(employeeProjectAllocations.effectiveFrom, day)));
  for (const id of new Set(rows.map((r) => r.employeeId))) {
    const shares = setInForce(rows.filter((r) => r.employeeId === id).map((r) => ({ effectiveFrom: r.effectiveFrom, projectId: r.projectId, percent: Number(r.percent) })), day);
    if (shares.length > 0) out.set(id, shares);
  }
  return out;
}

/** Every active employee with the shares in force now and any set still to start. */
export async function listEmployeeAllocations(tenantId: string, today: string): Promise<EmployeeAllocationRow[]> {
  const [people, rows] = await Promise.all([
    db.select({ id: employees.id, code: employees.employeeCode, name: employees.fullName }).from(employees).where(and(eq(employees.tenantId, tenantId), eq(employees.employmentStatus, "active"))).orderBy(asc(employees.fullName)),
    db.select().from(employeeProjectAllocations).where(eq(employeeProjectAllocations.tenantId, tenantId)),
  ]);
  return people.map((p) => {
    const mine = rows.filter((r) => r.employeeId === p.id).map((r) => ({ effectiveFrom: r.effectiveFrom, projectId: r.projectId, percent: Number(r.percent) }));
    const dates = [...new Set(mine.map((m) => m.effectiveFrom))].sort();
    const startedDates = dates.filter((d) => d <= today);
    const current = startedDates.length > 0 ? { effectiveFrom: startedDates[startedDates.length - 1], shares: setInForce(mine, today) } : null;
    const later = dates.filter((d) => d > today);
    const upcoming = later.length > 0 ? { effectiveFrom: later[later.length - 1], shares: setInForce(mine, later[later.length - 1]) } : null;
    return { employeeId: p.id, code: p.code, name: p.name, current, upcoming };
  });
}

/**
 * Saves an employee's shares from a day on (the first day of a month: the screen passes it), replacing any set already saved for that day. With no shares it records
 * that nothing is allocated from that day. Salary sheets already posted are never changed.
 */
export async function saveEmployeeAllocation(tenantId: string, userId: string, employeeId: string, effectiveFrom: string, shares: Share[]): Promise<void> {
  if (!validateADDate(effectiveFrom)) throw new Error("Choose the month the shares start from.");
  const problem = sharesProblem(shares);
  if (problem) throw new Error(problem);
  const [employee] = await db.select({ name: employees.fullName }).from(employees).where(and(eq(employees.id, employeeId), eq(employees.tenantId, tenantId))).limit(1);
  if (!employee) throw new Error("Employee not found.");
  // Each project must be this organization's.
  if (shares.length > 0) {
    const found = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.tenantId, tenantId), inArray(projects.id, shares.map((s) => s.projectId))));
    if (found.length !== shares.length) throw new Error("A share names a project that isn't in this organization.");
  }
  let rows = shares.map((s) => ({ tenantId, employeeId, projectId: s.projectId, percent: s.percent.toFixed(2), effectiveFrom }));
  if (rows.length === 0) {
    // "Nothing allocated from this day" is kept as a 0% share on any project, so the set exists and ends the one before it.
    const [any] = await db.select({ id: projects.id }).from(projects).where(eq(projects.tenantId, tenantId)).limit(1);
    if (!any) return;
    rows = [{ tenantId, employeeId, projectId: any.id, percent: "0.00", effectiveFrom }];
  }
  await db.transaction(async (tx) => {
    await tx.delete(employeeProjectAllocations).where(and(eq(employeeProjectAllocations.tenantId, tenantId), eq(employeeProjectAllocations.employeeId, employeeId), eq(employeeProjectAllocations.effectiveFrom, effectiveFrom)));
    await tx.insert(employeeProjectAllocations).values(rows);
  });
  await logAuditEvent({ tenantId, userId, action: "employee_project_allocation_saved", entityType: "employee", entityId: employeeId, after: { employee: employee.name, from: effectiveFrom, shares: shares.map((s) => `${s.percent}%`).join(", ") || "none" } });
}
