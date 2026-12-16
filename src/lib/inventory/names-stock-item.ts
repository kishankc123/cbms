import { normalizeName } from "@/lib/sales/import/values";

/** The stock item a typed description names (its whole name appears in it, whatever the capitals and punctuation), the longest name first; null when none. */
export function namedStockItem(description: string, names: string[]): string | null {
  const text = ` ${normalizeName(description)} `;
  let best: string | null = null;
  for (const name of names) {
    const n = normalizeName(name);
    if (n.length < 3 || !text.includes(` ${n} `)) continue;
    if (!best || n.length > normalizeName(best).length) best = name;
  }
  return best;
}
