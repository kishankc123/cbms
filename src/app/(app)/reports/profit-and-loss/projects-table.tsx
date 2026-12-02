import { money } from "@/lib/ledger/pnl-compare-rules";
import type { PnlByProject, PnlRow } from "@/lib/projects/pnl-by-project-rules";
import { NUM, tone } from "./comparative-table";

const th = "px-2.5 py-1.5 font-medium text-right";

/** The Profit & Loss with a column for each project, one for what is not assigned, and the total (which is the ordinary Profit & Loss). */
export function ProjectsPnlTable({ data }: { data: PnlByProject }) {
  const keys = data.columns.map((c) => c.key);
  const cells = (r: PnlRow) => (
    <>
      {keys.map((k) => (
        <td key={k} className={NUM}>
          {money(r.amounts[k] ?? 0)}
        </td>
      ))}
      <td className={`${NUM} font-medium`}>{money(r.total)}</td>
    </>
  );
  const totalRow = (label: string, pick: (t: { income: number; expenses: number; net: number }) => number, grand: number, strong?: boolean) => (
    <tr className={`border-t border-line-strong font-medium ${strong ? "bg-surface-2 text-[13.5px]" : ""}`}>
      <td className="px-2.5 py-1.5">{label}</td>
      {keys.map((k) => (
        <td key={k} className={`${NUM} ${strong ? tone(pick(data.totals[k])) : ""}`}>
          {money(pick(data.totals[k]))}
        </td>
      ))}
      <td className={`${NUM} ${strong ? tone(grand) : ""}`}>{money(grand)}</td>
    </tr>
  );
  if (data.columns.length === 0) return <p className="px-2.5 py-4 text-[13px] text-ink-2">No income or expenses in this period.</p>;
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr className="border-b border-line-strong">
          <th className={`${th} text-left`} style={{ textAlign: "left" }}>
            Account
          </th>
          {data.columns.map((c) => (
            <th key={c.key} className={th}>
              {c.label}
            </th>
          ))}
          <th className={th}>Total</th>
        </tr>
      </thead>
      <tbody>
        <tr className="bg-surface-2 text-xs font-medium text-ink-2">
          <td colSpan={keys.length + 2} className="px-2.5 py-1">
            Income
          </td>
        </tr>
        {data.income.map((r) => (
          <tr key={r.accountId}>
            <td className="px-2.5 py-1">
              {r.code} {r.name}
            </td>
            {cells(r)}
          </tr>
        ))}
        {totalRow("Total income", (t) => t.income, data.grand.income)}
        <tr aria-hidden>
          <td colSpan={keys.length + 2} className="h-3" />
        </tr>
        <tr className="bg-surface-2 text-xs font-medium text-ink-2">
          <td colSpan={keys.length + 2} className="px-2.5 py-1">
            Costs and expenses
          </td>
        </tr>
        {data.expenses.map((r) => (
          <tr key={r.accountId}>
            <td className="px-2.5 py-1">
              {r.code} {r.name}
            </td>
            {cells(r)}
          </tr>
        ))}
        {totalRow("Total costs and expenses", (t) => t.expenses, data.grand.expenses)}
        {totalRow("Net profit / (loss)", (t) => t.net, data.grand.net, true)}
      </tbody>
    </table>
  );
}
