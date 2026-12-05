import { notFound } from "next/navigation";
import { guardView } from "@/components/page-guard";
import { can, requireTenantSession } from "@/lib/session";
import { todayIso } from "@/lib/calendar";
import { projectsEnabled } from "@/lib/projects/tags";
import { getProject, projectActivity, projectBudgetLines, projectCheck, projectFigures } from "@/lib/projects/projects";
import { getCustomerAdvanceBalance } from "@/lib/ledger/advance-accounts";
import { tenants } from "@/db/schema";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { getProjectFormOptions } from "../actions";
import { ProjectsOff } from "../projects-off";
import { ProjectView } from "./project-view";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const denied = await guardView("projects");
  if (denied) return denied;
  const session = await requireTenantSession();
  if (!(await projectsEnabled(session.tenantId))) return <ProjectsOff role={session.role} />;

  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const project = await getProject(session.tenantId, id);
  if (!project) notFound();

  const canEdit = can(session, "projects", "edit");
  const [figures, budgetLines, activity, check, advance, options, [tenant]] = await Promise.all([
    projectFigures(session.tenantId, [id]),
    projectBudgetLines(session.tenantId, id),
    projectActivity(session.tenantId, id),
    projectCheck(session.tenantId, id),
    project.customerId ? getCustomerAdvanceBalance(session.tenantId, project.customerId) : Promise.resolve(0),
    canEdit ? getProjectFormOptions() : Promise.resolve(null),
    db.select({ name: tenants.companyName }).from(tenants).where(eq(tenants.id, session.tenantId)).limit(1),
  ]);

  return (
    <ProjectView
      project={project}
      figures={figures.get(id)!}
      budgetLines={budgetLines}
      activity={activity}
      check={check}
      advance={advance}
      options={options}
      today={todayIso()}
      calendar={session.calendar}
      company={tenant?.name ?? ""}
    />
  );
}
