// Profit & Loss with one column for each project, one for everything not assigned to a project, and a total. The total column is the ordinary Profit & Loss.
// The table is built here, with no database, so the screen and the tests use the same figures.

export const NONE = "none";
const round2 = (n: number) => Math.round(n * 100) / 100;

export type PnlColumn = { key: string; label: string };
export type PnlRow = { accountId: string; code: string; name: string; amounts: Record<string, number>; total: number };
export type PnlByProject = {
  columns: PnlColumn[];
  income: PnlRow[];
  expenses: PnlRow[];
  /** Revenue, costs and net profit of each column, and of all of them together. */
  totals: Record<string, { income: number; expenses: number; net: number }>;
  grand: { income: number; expenses: number; net: number };
};

export type RawLine = { accountId: string; code: string; name: string; category: "income" | "expense"; projectId: string | null; /** credit minus debit */ net: number };

/** Builds the table from lines summed by account and project. Pure. */
export function buildPnlByProject(raw: RawLine[], names: Map<string, string>): PnlByProject {
  const rows = new Map<string, PnlRow & { category: "income" | "expense" }>();
  const used = new Set<string>();
  for (const l of raw) {
    const amount = round2(l.category === "income" ? l.net : -l.net);
    if (amount === 0) continue;
    const key = l.projectId ?? NONE;
    used.add(key);
    const row = rows.get(l.accountId) ?? { accountId: l.accountId, code: l.code, name: l.name, amounts: {}, total: 0, category: l.category };
    row.amounts[key] = round2((row.amounts[key] ?? 0) + amount);
    row.total = round2(row.total + amount);
    rows.set(l.accountId, row);
  }
  const projectKeys = [...used].filter((k) => k !== NONE).sort((a, b) => (names.get(a) ?? "").localeCompare(names.get(b) ?? ""));
  const columns: PnlColumn[] = [...projectKeys.map((k) => ({ key: k, label: names.get(k) ?? "Project" })), ...(used.has(NONE) ? [{ key: NONE, label: "Not assigned" }] : [])];
  const byCode = (a: PnlRow, b: PnlRow) => a.code.localeCompare(b.code);
  const pick = (category: "income" | "expense") => [...rows.values()].filter((r) => r.category === category && r.total !== 0).sort(byCode).map(({ category: _c, ...r }) => (void _c, r));
  const income = pick("income");
  const expenses = pick("expense");

  const totals: PnlByProject["totals"] = {};
  const sum = (list: PnlRow[], key: string) => round2(list.reduce((s, r) => s + (r.amounts[key] ?? 0), 0));
  for (const c of columns) {
    const i = sum(income, c.key);
    const e = sum(expenses, c.key);
    totals[c.key] = { income: i, expenses: e, net: round2(i - e) };
  }
  const grandIncome = round2(income.reduce((s, r) => s + r.total, 0));
  const grandExpenses = round2(expenses.reduce((s, r) => s + r.total, 0));
  return { columns, income, expenses, totals, grand: { income: grandIncome, expenses: grandExpenses, net: round2(grandIncome - grandExpenses) } };
}
