import { guardView } from "@/components/page-guard";
import Link from "next/link";
import { requireTenantSession } from "@/lib/session";
import { payrollSummary } from "@/lib/payroll/payroll-summary";
import { validateADDate } from "@/lib/calendar";
import { getFiscalRange, getActiveFiscalYear, fiscalYearDefaultRange } from "@/lib/fiscal";
import { D } from "@/components/calendar/date-text";
import { ReportFilter } from "@/components/calendar/report-filter";
import { BackButton } from "@/components/ui/back-button";
import { PageHeader } from "@/components/ui/page-header";

const asIso = (v: string | string[] | undefined) => (typeof v === "string" && validateADDate(v) ? v : null);
const fmt = (n: number) => n.toFixed(2);

export default async function PayrollSummaryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const denied = await guardView("report:payroll-summary");
  if (denied) return denied;
  const session = await requireTenantSession();
  const sp = await searchParams;
  const [fiscal, activeFiscalYear] = await Promise.all([getFiscalRange(session.tenantId), getActiveFiscalYear(session.tenantId)]);
  const dflt = fiscalYearDefaultRange(activeFiscalYear, session.calendar);
  let from = asIso(sp.from) ?? dflt.from;
  const to = asIso(sp.to) ?? dflt.to;
  if (from > to) from = to;

  const { runs } = await payrollSummary(session.tenantId, new Date(from + "T00:00:00Z"), new Date(to + "T00:00:00Z"));

  const totals = runs.reduce(
    (acc, r) => ({
      employeeCount: acc.employeeCount + r.employeeCount,
      grossPay: acc.grossPay + r.grossPay,
      allowances: acc.allowances + r.allowances,
      incentives: acc.incentives + r.incentives,
      deductions: acc.deductions + r.deductions,
      overtimeAmount: acc.overtimeAmount + r.overtimeAmount,
      benefitsAmount: acc.benefitsAmount + r.benefitsAmount,
      advanceRecovered: acc.advanceRecovered + r.advanceRecovered,
      tdsAmount: acc.tdsAmount + r.tdsAmount,
      netPay: acc.netPay + r.netPay,
    }),
    { employeeCount: 0, grossPay: 0, allowances: 0, incentives: 0, deductions: 0, overtimeAmount: 0, benefitsAmount: 0, advanceRecovered: 0, tdsAmount: 0, netPay: 0 }
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <BackButton href="/reports" label="Back to Reports" />
        <PageHeader title="Payroll Summary" className="!mb-0" />
      </div>
      <ReportFilter from={from} to={to} fiscal={fiscal} />
      <p className="text-sm text-gray-500">
        <D value={from} /> – <D value={to} />
      </p>

      <table className="border-collapse text-[13px] w-full">
        <thead className="text-left text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
          <tr>
            <th className="px-2.5 py-1.5 font-medium">Payroll Run</th>
            <th className="px-2.5 py-1.5 font-medium text-right">Employees</th>
            <th className="px-2.5 py-1.5 font-medium text-right">Gross Pay</th>
            <th className="px-2.5 py-1.5 font-medium text-right">Allowances</th>
            <th className="px-2.5 py-1.5 font-medium text-right">Incentives</th>
            <th className="px-2.5 py-1.5 font-medium text-right">Overtime</th>
            <th className="px-2.5 py-1.5 font-medium text-right">Benefits</th>
            <th className="px-2.5 py-1.5 font-medium text-right">Deductions</th>
            <th className="px-2.5 py-1.5 font-medium text-right">TDS</th>
            <th className="px-2.5 py-1.5 font-medium text-right">Advance Recovered</th>
            <th className="px-2.5 py-1.5 font-medium text-right">Net Pay</th>
            <th className="px-2.5 py-1.5 font-medium"></th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.runId} className="border-b border-line transition-colors hover:bg-hover">
              <td className="px-2.5 py-1.5">{r.label}</td>
              <td className="px-2.5 py-1.5 text-right">{r.employeeCount}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(r.grossPay)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(r.allowances)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(r.incentives)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(r.overtimeAmount)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(r.benefitsAmount)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(r.deductions)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(r.tdsAmount)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(r.advanceRecovered)}</td>
              <td className="px-2.5 py-1.5 text-right font-medium">{fmt(r.netPay)}</td>
              <td className="px-2.5 py-1.5 whitespace-nowrap">
                <Link href={`/payroll/salary-sheet/${r.runId}`} className="text-xs text-[var(--accent-text)] hover:underline">
                  Open in Salary Sheet
                </Link>
              </td>
            </tr>
          ))}
          {runs.length === 0 && (
            <tr>
              <td colSpan={12} className="px-4 py-6 text-center text-gray-400">
                No finalized payroll runs in this period
              </td>
            </tr>
          )}
        </tbody>
        {runs.length > 0 && (
          <tfoot>
            <tr className="border-t-2 border-gray-300 bg-gray-50 font-semibold">
              <td className="px-2.5 py-1.5">Total</td>
              <td className="px-2.5 py-1.5 text-right">{totals.employeeCount}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(totals.grossPay)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(totals.allowances)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(totals.incentives)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(totals.overtimeAmount)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(totals.benefitsAmount)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(totals.deductions)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(totals.tdsAmount)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(totals.advanceRecovered)}</td>
              <td className="px-2.5 py-1.5 text-right">{fmt(totals.netPay)}</td>
              <td className="px-2.5 py-1.5"></td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
