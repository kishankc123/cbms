// The rules of staff time allocation that need no database: whether a set of shares is valid, which dated set is in force, and how an expense line is split by it.

import type { PostLineInput } from "@/lib/ledger/post";
import { allocateByAmount } from "./rules";

const round2 = (n: number) => Math.round(n * 100) / 100;

export type Share = { projectId: string; percent: number };
export type AllocationSet = { effectiveFrom: string; shares: Share[] };


/** What is wrong with a set of shares, in plain words, or null. */
export function sharesProblem(shares: Share[]): string | null {
  const seen = new Set<string>();
  for (const s of shares) {
    if (!s.projectId) return "Choose a project for every share, or remove the empty line.";
    if (!(s.percent > 0) || s.percent > 100) return "Every share must be above 0 and at most 100 percent.";
    if (seen.has(s.projectId)) return "A project can only appear once for an employee.";
    seen.add(s.projectId);
  }
  if (round2(shares.reduce((t, s) => t + s.percent, 0)) > 100) return "The shares add up to more than 100 percent.";
  return null;
}

/** The set of shares in force on a day, from an employee's dated sets (a set with only 0% shares means nothing is allocated from its date). Pure. */
export function setInForce(sets: { effectiveFrom: string; projectId: string; percent: number }[], day: string): Share[] {
  const started = sets.filter((s) => s.effectiveFrom <= day);
  if (started.length === 0) return [];
  const latest = started.reduce((m, s) => (s.effectiveFrom > m ? s.effectiveFrom : m), started[0].effectiveFrom);
  return started.filter((s) => s.effectiveFrom === latest && s.percent > 0).map((s) => ({ projectId: s.projectId, percent: s.percent }));
}

/**
 * Splits one expense line between an employee's projects by their shares; the rest of the amount stays on the line unassigned. With no shares the line comes
 * back as it was. The parts always add up to the amount.
 */
export function splitLine(line: PostLineInput, shares: Share[]): PostLineInput[] {
  const amount = line.debitAmount ?? 0;
  if (shares.length === 0 || !(amount > 0)) return [line];
  const rest = Math.max(round2(100 - shares.reduce((t, s) => t + s.percent, 0)), 0);
  const parts = allocateByAmount(amount, [...shares.map((s) => s.percent), rest]);
  const out: PostLineInput[] = shares.flatMap((s, i) => (parts[i] > 0 ? [{ ...line, debitAmount: parts[i], projectId: s.projectId }] : []));
  if (parts[shares.length] > 0) out.push({ ...line, debitAmount: parts[shares.length], projectId: null });
  return out;
}

export type EmployeeAllocationRow = { employeeId: string; code: string; name: string; /** What applies today. */ current: { effectiveFrom: string; shares: Share[] } | null; /** The latest set, when it has not started yet. */ upcoming: { effectiveFrom: string; shares: Share[] } | null };
