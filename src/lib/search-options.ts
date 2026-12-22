// What a type-to-search list shows, and in which order (pure rules, unit-tested).

export type SearchOption = {
  id: string;
  name: string;
  code?: string;
  /** The heading it is listed under; also searched. */
  group?: string | null;
  disabled?: boolean;
};

export const optionLabel = (o: Pick<SearchOption, "code" | "name">) => (o.code ? `${o.code} — ${o.name}` : o.name);

/** The words typed. A dash standing alone is only the one between a code and its name. */
export const searchWords = (typed: string): string[] =>
  typed
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w && !/^[—–-]$/.test(w));

/** Under their headings, each heading once and in the order it first appears. */
export function grouped<T extends SearchOption>(options: readonly T[]): T[] {
  const by = new Map<string, T[]>();
  for (const o of options) {
    const key = o.group ?? "";
    const list = by.get(key);
    if (list) list.push(o);
    else by.set(key, [o]);
  }
  return [...by.values()].flat();
}

/**
 * Every option holding all the words typed, in its code, name or heading. Codes that start with what was typed come first, then names that do,
 * then names with a word that does, then the rest; within each, the list's own order.
 */
export function searchOptions<T extends SearchOption>(options: readonly T[], typed: string): T[] {
  const words = searchWords(typed);
  if (words.length === 0) return grouped(options);
  const [first] = words;
  const phrase = words.join(" ");
  const found: { o: T; rank: number }[] = [];
  for (const o of options) {
    const code = (o.code ?? "").toLowerCase();
    const name = o.name.toLowerCase();
    const all = `${code} ${name} ${(o.group ?? "").toLowerCase()}`;
    if (!words.every((w) => all.includes(w))) continue;
    const rank = code === first ? 0 : code.startsWith(first) ? 1 : name.startsWith(phrase) ? 2 : name.startsWith(first) ? 3 : name.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(first)) ? 4 : name.includes(first) ? 5 : 6;
    found.push({ o, rank });
  }
  return found.sort((a, b) => a.rank - b.rank).map((f) => f.o);
}

const CATEGORY_LABEL: Record<string, string> = { asset: "Assets", liability: "Liabilities", equity: "Equity", income: "Income", expense: "Expenses" };

type Account = { id: string; code: string; name: string; category?: string; subCategory?: string | null; parentAccountId?: string | null };

/** Accounts with the heading each is listed under: the account above it, or else its place in the Chart of Accounts. */
export function withAccountGroups<T extends Account>(accounts: readonly T[]): (T & { group: string | null })[] {
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  return accounts.map((a) => ({ ...a, group: (a.parentAccountId && names.get(a.parentAccountId)) || a.subCategory || CATEGORY_LABEL[a.category ?? ""] || null }));
}
