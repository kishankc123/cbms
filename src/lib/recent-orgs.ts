// The companies last opened in this browser, for the top of the company switcher (pure rules, unit-tested).

export const RECENT_ORGS_KEY = "workdela.recent-organizations";
export const RECENT_SHOWN = 3;
/** Search and the recent companies appear once there are more companies than this. */
export const LONG_LIST_OVER = 6;

/** What was saved, or nothing when it is missing or not what we wrote. */
export function parseRecent(saved: string | null): string[] {
  try {
    const ids: unknown = JSON.parse(saved ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** The company just opened goes first. A few more are kept than are shown, so one that is no longer yours leaves no gap. */
export const withOpened = (recent: readonly string[], id: string): string[] => [id, ...recent.filter((x) => x !== id)].slice(0, 10);

type Org = { tenantId: string; companyName: string };

/** The list in the order it is shown: what matches the search, or the recent companies and then the others. */
export function switcherList<T extends Org>(orgs: readonly T[], recent: readonly string[], search: string): { recent: T[]; others: T[] } {
  const q = search.trim().toLowerCase();
  if (q) return { recent: [], others: orgs.filter((o) => o.companyName.toLowerCase().includes(q)) };
  if (orgs.length <= LONG_LIST_OVER) return { recent: [], others: [...orgs] };
  const top = recent.flatMap((id) => orgs.find((o) => o.tenantId === id) ?? []).slice(0, RECENT_SHOWN);
  return { recent: top, others: orgs.filter((o) => !top.includes(o)) };
}
