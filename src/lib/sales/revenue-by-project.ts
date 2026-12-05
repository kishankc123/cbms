import { groupByProject } from "@/lib/projects/line-projects";
import { resolveRevenueLines } from "./revenue-accounts";

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The revenue lines of an invoice, one per revenue account and project. Each line goes to its own revenue account (its item's, else Sales Revenue), or all to
 * the account chosen for the invoice; lines on different projects are kept apart so each project gets its own revenue.
 */
export async function revenueLinesByProject(
  tenantId: string,
  revenueAccountId: string | null,
  lines: { itemId: string | null }[],
  taxable: number[],
  lineProjects: (string | null)[]
): Promise<{ accountId: string; amount: number; projectId: string | null }[]> {
  const out: { accountId: string; amount: number; projectId: string | null }[] = [];
  for (const [projectId, at] of groupByProject(lineProjects)) {
    if (revenueAccountId) out.push({ accountId: revenueAccountId, amount: round2(at.reduce((s, i) => s + taxable[i], 0)), projectId });
    else for (const r of await resolveRevenueLines(tenantId, at.map((i) => ({ itemId: lines[i].itemId, amount: taxable[i] })))) out.push({ ...r, projectId });
  }
  return out;
}
