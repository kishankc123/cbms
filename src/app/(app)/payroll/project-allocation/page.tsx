import { guardView } from "@/components/page-guard";
import { can, requireTenantSession } from "@/lib/session";
import { todayIso } from "@/lib/calendar";
import { projectsEnabled } from "@/lib/projects/tags";
import { listProjects } from "@/lib/projects/projects";
import { listEmployeeAllocations } from "@/lib/projects/allocations";
import { ProjectsOff } from "../../projects/projects-off";
import { AllocationView } from "./allocation-view";

export default async function ProjectAllocationPage() {
  const denied = await guardView("payroll");
  if (denied) return denied;
  const session = await requireTenantSession();
  if (!(await projectsEnabled(session.tenantId))) return <ProjectsOff role={session.role} />;
  if (!can(session, "projects", "view")) return <p className="text-sm text-ink-2">Your role can&apos;t see projects, so it can&apos;t share staff time between them.</p>;

  const today = todayIso();
  const [rows, projectList] = await Promise.all([listEmployeeAllocations(session.tenantId, today), listProjects(session.tenantId)]);
  return <AllocationView rows={rows} projects={projectList.map((p) => ({ id: p.id, name: p.name, closed: p.status === "closed" }))} canEdit={can(session, "payroll", "edit")} today={today} calendar={session.calendar} />;
}
