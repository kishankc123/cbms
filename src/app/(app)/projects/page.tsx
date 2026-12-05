import { guardView } from "@/components/page-guard";
import { can, requireTenantSession } from "@/lib/session";
import { todayIso } from "@/lib/calendar";
import { projectsEnabled } from "@/lib/projects/tags";
import { listProjects, projectFigures } from "@/lib/projects/projects";
import { getProjectFormOptions } from "./actions";
import { getTrackInventory } from "@/lib/inventory/stock";
import { ProjectsOff } from "./projects-off";
import { ProjectsView } from "./projects-view";

export default async function ProjectsPage() {
  const denied = await guardView("projects");
  if (denied) return denied;
  const session = await requireTenantSession();
  if (!(await projectsEnabled(session.tenantId))) return <ProjectsOff role={session.role} />;

  const canCreate = can(session, "projects", "create");
  const list = await listProjects(session.tenantId);
  const stockForProjects = can(session, "inventory", "view") && (await getTrackInventory(session.tenantId));
  const [figures, options] = await Promise.all([projectFigures(session.tenantId, list.map((p) => p.id)), canCreate ? getProjectFormOptions() : Promise.resolve(null)]);

  return (
    <ProjectsView
      projects={list.map((p) => ({ ...p, figures: figures.get(p.id)! }))}
      today={todayIso()}
      calendar={session.calendar}
      options={options}
      stockForProjects={stockForProjects}
    />
  );
}
