import { guardView } from "@/components/page-guard";
import { can, requireTenantSession } from "@/lib/session";
import { projectsEnabled } from "@/lib/projects/tags";
import { listProjects } from "@/lib/projects/projects";
import { ProjectsOff } from "../projects-off";
import { AssignView } from "./assign-view";

export default async function AssignEntriesPage() {
  const denied = await guardView("projects");
  if (denied) return denied;
  const session = await requireTenantSession();
  if (!(await projectsEnabled(session.tenantId))) return <ProjectsOff role={session.role} />;
  if (!can(session, "projects", "edit")) return <p className="text-sm text-ink-2">Your role can see projects but not change which project an entry belongs to.</p>;

  const list = await listProjects(session.tenantId);
  return <AssignView projects={list.map((p) => ({ id: p.id, name: p.name, closed: p.status === "closed" }))} calendar={session.calendar} />;
}
