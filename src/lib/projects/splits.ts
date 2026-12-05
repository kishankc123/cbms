import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { projectSplits } from "@/db/schema";
import type { PostLineInput } from "@/lib/ledger/post";
import { allocateByAmount, type CostSplit } from "./rules";
import { resolveProjectTag } from "./tags";

// An expense whose cost is shared between projects: the parts are kept (so the expense opens as it was saved), and its cost line is posted as one line per part.

export async function loadSplits(tenantId: string, sourceId: string, sourceType = "expense"): Promise<CostSplit[]> {
  const rows = await db.select().from(projectSplits).where(and(eq(projectSplits.tenantId, tenantId), eq(projectSplits.sourceType, sourceType), eq(projectSplits.sourceId, sourceId)));
  return rows.map((r) => ({ projectId: r.projectId, amount: Number(r.amount) }));
}

export async function replaceSplits(tenantId: string, sourceId: string, splits: CostSplit[] | null, sourceType = "expense") {
  await db.delete(projectSplits).where(and(eq(projectSplits.tenantId, tenantId), eq(projectSplits.sourceType, sourceType), eq(projectSplits.sourceId, sourceId)));
  if (splits && splits.length > 0) await db.insert(projectSplits).values(splits.map((s) => ({ tenantId, sourceType, sourceId, projectId: s.projectId, amount: s.amount.toFixed(2) })));
}

/** Checks each project of a split (this organization's, open unless the expense already had a part on it, and project accounting on). Returns the parts as given. */
export async function resolveSplits(tenantId: string, splits: CostSplit[], before: CostSplit[] = []): Promise<CostSplit[]> {
  const had = new Set(before.map((s) => s.projectId).filter((p): p is string => Boolean(p)));
  for (const s of splits) if (s.projectId) await resolveProjectTag(tenantId, s.projectId, had.has(s.projectId) ? s.projectId : undefined);
  return splits.map((s) => ({ projectId: s.projectId || null, amount: Math.round(s.amount * 100) / 100 }));
}

/** Replaces the expense's cost line (the debit to its category) with one line per part, sharing the amount in proportion to the parts. Other lines are left alone. */
export function applySplitToLines(lines: PostLineInput[], categoryAccountId: string, splits: CostSplit[]): PostLineInput[] {
  const at = lines.findIndex((l) => l.accountId === categoryAccountId && (l.debitAmount ?? 0) > 0);
  if (at < 0) return lines;
  const cost = lines[at];
  const parts = allocateByAmount(cost.debitAmount ?? 0, splits.map((s) => s.amount));
  const replacement: PostLineInput[] = splits.flatMap((s, i) => (parts[i] > 0 ? [{ accountId: cost.accountId, debitAmount: parts[i], description: cost.description, projectId: s.projectId }] : []));
  return [...lines.slice(0, at), ...replacement, ...lines.slice(at + 1)];
}
