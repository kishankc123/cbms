import { describe, expect, it } from "vitest";
import { buildPnlByProject, NONE, type RawLine } from "./pnl-by-project-rules";

const names = new Map([["k", "Kapan Road"], ["p", "Pokhara"]]);
const line = (accountId: string, code: string, category: "income" | "expense", projectId: string | null, net: number): RawLine => ({ accountId, code, name: `Account ${code}`, category, projectId, net });

describe("Profit & Loss by project", () => {
  const raw = [
    line("rev", "4000", "income", "k", 600000),
    line("rev", "4000", "income", "p", 150000),
    line("mat", "5050", "expense", "k", -240000), // an expense is credit minus debit, so negative
    line("mat", "5050", "expense", "p", -40000),
    line("sal", "5200", "expense", "k", -60000),
    line("sal", "5200", "expense", "p", -30000),
    line("sal", "5200", "expense", null, -100000),
    line("rent", "5100", "expense", null, -50000),
    line("zero", "5999", "expense", "k", 0),
  ];
  const t = buildPnlByProject(raw, names);

  it("has a column for each project with activity, then not assigned", () => {
    expect(t.columns.map((c) => c.label)).toEqual(["Kapan Road", "Pokhara", "Not assigned"]);
    expect(t.columns[2].key).toBe(NONE);
  });

  it("leaves out accounts with nothing in them and orders rows by account code", () => {
    expect(t.income.map((r) => r.code)).toEqual(["4000"]);
    expect(t.expenses.map((r) => r.code)).toEqual(["5050", "5100", "5200"]);
  });

  it("totals each column and all of them together", () => {
    expect(t.totals.k).toEqual({ income: 600000, expenses: 300000, net: 300000 });
    expect(t.totals.p).toEqual({ income: 150000, expenses: 70000, net: 80000 });
    expect(t.totals[NONE]).toEqual({ income: 0, expenses: 150000, net: -150000 });
    expect(t.grand).toEqual({ income: 750000, expenses: 520000, net: 230000 });
    expect(t.expenses.find((r) => r.code === "5200")).toMatchObject({ amounts: { k: 60000, p: 30000, [NONE]: 100000 }, total: 190000 });
  });

  it("the columns add up to the total", () => {
    const net = Object.values(t.totals).reduce((s, c) => s + c.net, 0);
    expect(net).toBe(t.grand.net);
  });

  it("with no lines it has no columns", () => {
    expect(buildPnlByProject([], names)).toMatchObject({ columns: [], income: [], expenses: [], grand: { income: 0, expenses: 0, net: 0 } });
  });
});
