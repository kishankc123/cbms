// What the bank reconciliation list can be narrowed to and put in order by (pure, unit-tested).

export type ReconcileTab = "todo" | "matched" | "flagged" | "all";
/** What a bank line is waiting for: nothing, your OK on an exact or a likely match, or a transaction to be found or created. */
export type LineState = "matched" | "exact" | "likely" | "none";
export type ReconcileKind = "all" | Exclude<LineState, "matched">;

export const RECONCILE_SORTS = [
  { key: "newest", label: "Newest first" },
  { key: "oldest", label: "Oldest first" },
  { key: "largest", label: "Largest amount" },
  { key: "smallest", label: "Smallest amount" },
] as const;
export type ReconcileSort = (typeof RECONCILE_SORTS)[number]["key"];

export const RECONCILE_SIZES = [50, 100, 200] as const;
export type ReconcileView = { tab: ReconcileTab; kind: ReconcileKind; q: string; sort: ReconcileSort; page: number; size: number };
export const DEFAULT_RECONCILE_VIEW: ReconcileView = { tab: "todo", kind: "all", q: "", sort: "newest", page: 1, size: 50 };

export const reconcileSortOf = (v: unknown): ReconcileSort => RECONCILE_SORTS.find((s) => s.key === v)?.key ?? "newest";
export const reconcileSizeOf = (v: unknown): number => RECONCILE_SIZES.find((s) => s === Number(v)) ?? 50;

type Sortable = { id: string; transactionDate: string; amount: number };

/** Amounts are compared by size, whichever way the money went. Lines that tie keep the newest first. */
export function compareLines(sort: ReconcileSort): (a: Sortable, b: Sortable) => number {
  const newest = (a: Sortable, b: Sortable) => b.transactionDate.localeCompare(a.transactionDate) || a.id.localeCompare(b.id);
  if (sort === "oldest") return (a, b) => a.transactionDate.localeCompare(b.transactionDate) || a.id.localeCompare(b.id);
  if (sort === "largest") return (a, b) => Math.abs(b.amount) - Math.abs(a.amount) || newest(a, b);
  if (sort === "smallest") return (a, b) => Math.abs(a.amount) - Math.abs(b.amount) || newest(a, b);
  return newest;
}

/** A bank line's own words, its flag note, or its amount typed with or without commas. */
export function lineMatchesSearch(line: { description: string | null; reference: string | null; flagNote: string | null; amount: number }, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  if ([line.description, line.reference, line.flagNote].some((t) => t?.toLowerCase().includes(q))) return true;
  const number = q.replace(/[,\s]/g, "").replace(/^-/, "");
  return /^\d+(\.\d*)?$/.test(number) && Math.abs(line.amount).toFixed(2).includes(number);
}

/** One page of a list. A page past the end (its last line was just matched, say) becomes the last page. */
export function pageOf<T>(rows: readonly T[], page: number, size: number): { rows: T[]; page: number } {
  const last = Math.max(Math.ceil(rows.length / size), 1);
  const p = Math.min(Math.max(Math.trunc(page) || 1, 1), last);
  return { rows: rows.slice((p - 1) * size, p * size), page: p };
}
