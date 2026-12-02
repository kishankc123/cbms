import { guardView } from "@/components/page-guard";
import { can, requireTenantSession } from "@/lib/session";
import { todayIso } from "@/lib/calendar";
import { projectsEnabled } from "@/lib/projects/tags";
import { listProjects } from "@/lib/projects/projects";
import { listStockIssues, itemNames } from "@/lib/projects/stock-issues";
import { getTrackInventory } from "@/lib/inventory/stock";
import { getInventoryValuation } from "@/lib/inventory/valuation";
import { ProjectsOff } from "../projects-off";
import { StockView } from "./stock-view";

export default async function ProjectStockPage() {
  const denied = await guardView("projects");
  if (denied) return denied;
  const session = await requireTenantSession();
  if (!(await projectsEnabled(session.tenantId))) return <ProjectsOff role={session.role} />;
  if (!(await getTrackInventory(session.tenantId))) {
    return <p className="rounded-lg border border-line bg-surface p-4 text-[13px] text-ink-2">Taking stock out for a project needs Track COGS, which is off. Without it, record the project on the purchase itself. You can turn Track COGS on in Settings &gt; General.</p>;
  }
  const [projectList, docs, valuation] = await Promise.all([listProjects(session.tenantId), listStockIssues(session.tenantId), getInventoryValuation(session.tenantId)]);
  const names = await itemNames(session.tenantId, [...new Set(docs.flatMap((d) => d.lines.map((l) => l.itemId)))]);
  const canEdit = can(session, "projects", "edit") && can(session, "inventory", "edit");
  return (
    <StockView
      projects={projectList.map((p) => ({ id: p.id, name: p.name, closed: p.status === "closed" }))}
      items={valuation.items.filter((i) => i.isActive).map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, averageCost: i.averageCost }))}
      docs={docs.map((d) => ({ ...d, lines: d.lines.map((l) => ({ ...l, name: names.get(l.itemId) ?? "Item" })) }))}
      canEdit={canEdit}
      today={todayIso()}
      calendar={session.calendar}
    />
  );
}
