// Paging rules shared by the module lists (pure, unit-tested).

export const PAGE_SIZES = [25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 50;
/** Remembers, in this browser, how many rows a person likes to see in a list. */
export const PAGE_SIZE_COOKIE = "list_rows";

/** The first of the given values that is one of the sizes on offer, else the default. */
export function pageSizeOf(...values: (string | undefined)[]): number {
  for (const v of values) if ((PAGE_SIZES as readonly number[]).includes(Number(v))) return Number(v);
  return DEFAULT_PAGE_SIZE;
}

export const pageCount = (total: number, size: number) => Math.max(Math.ceil(total / size), 1);

/** The page numbers to show: the first, the last and those around the current one, with a gap where some are left out. */
export function pageNumbers(page: number, pages: number): (number | "gap")[] {
  const out: (number | "gap")[] = [];
  let last = 0;
  for (let n = 1; n <= pages; n++) {
    if (n !== 1 && n !== pages && Math.abs(n - page) > 1) continue;
    // A gap of one page is shown as that page: a "…" would take the same room.
    if (n - last === 2) out.push(n - 1);
    else if (n - last > 2) out.push("gap");
    out.push(n);
    last = n;
  }
  return out;
}
