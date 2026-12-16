// Which corrections still have to be posted, with no database in it.

export type ShortfallCost = { sourceId: string; date: string; accountId: string; projectId: string | null; cost: number };

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The difference between the corrections there should be and the ones already posted, for each document that brought goods in, account and project. A correction
 * sits on the document's own date. When that date (or the date of one already posted) is closed, only the total has to be right, and what is missing is posted today.
 */
export function shortfallPostings(wanted: ShortfallCost[], posted: ShortfallCost[], isOpen: (date: string) => boolean, today: string): ShortfallCost[] {
  const keyOf = (c: ShortfallCost) => `${c.sourceId}|${c.accountId}|${c.projectId ?? ""}`;
  const out: ShortfallCost[] = [];
  for (const key of new Set([...wanted, ...posted].map(keyOf))) {
    const want = wanted.filter((c) => keyOf(c) === key);
    const have = posted.filter((c) => keyOf(c) === key);
    const base = want[0] ?? have[0];
    const diff = new Map<string, number>();
    for (const c of want) diff.set(c.date, (diff.get(c.date) ?? 0) + c.cost);
    for (const c of have) diff.set(c.date, (diff.get(c.date) ?? 0) - c.cost);
    const settled = [...diff].filter(([, v]) => Math.abs(round2(v)) >= 0.005);
    if (settled.length === 0) continue;
    if ([...diff.keys()].every(isOpen)) {
      for (const [date, cost] of settled.sort(([a], [b]) => (a < b ? -1 : 1))) out.push({ ...base, date, cost: round2(cost) });
      continue;
    }
    const total = round2(settled.reduce((s, [, v]) => s + v, 0));
    if (Math.abs(total) >= 0.005) out.push({ ...base, date: want.length > 0 && isOpen(want[0].date) ? want[0].date : today, cost: total });
  }
  return out;
}
