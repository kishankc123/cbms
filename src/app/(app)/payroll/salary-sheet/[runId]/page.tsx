import { BackButton } from "@/components/ui/back-button";
import { guardView, guardSalary } from "@/components/page-guard";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { payrollRuns, payrollLines, employees } from "@/db/schema";
import { can, requireTenantSession } from "@/lib/session";
import { listRunAdjustments } from "@/lib/payroll/run-adjustments";
import { AdjustmentsPanel } from "./adjustments-panel";
import { IncentivesPanel } from "./incentives-panel";
import { roundsForMonth } from "@/lib/payroll/incentives";
import { RunStatusControls } from "./run-status-controls";
import { LeaveOutButton, NotInRunPanel } from "./run-people";
import { whyNotInRun } from "@/lib/payroll/run-eligibility";

import { D } from "@/components/calendar/date-text";
import { payrollPeriodLabel } from "@/lib/payroll/period-label";
import { getRunRecoveryBreakdown } from "@/lib/payroll/staff-advances";
import type { TdsWorking } from "@/lib/payroll/salary-tax-calc";
import { TdsCell } from "../../tds-working";
import Link from "next/link";
import { draftOverpaidAdjustments } from "@/lib/payroll/overpaid";
import { StatStrip } from "@/components/ui/stat-strip";
import { attendanceCheckedFor } from "@/lib/payroll/attendance";
import { ReportActions } from "../../reports/report-controls";
import type { Column, ReportTable } from "@/lib/payroll/payroll-reports";

export default async function PayrollRunPage({ params }: { params: Promise<{ runId: string }> }) {
  const denied = (await guardView("payroll")) ?? (await guardSalary());
  if (denied) return denied;
  const { runId } = await params;
  const session = await requireTenantSession();

  const [run] = await db
    .select()
    .from(payrollRuns)
    .where(and(eq(payrollRuns.id, runId), eq(payrollRuns.tenantId, session.tenantId)))
    .limit(1);
  if (!run) return <p className="text-sm text-red-600">Payroll run not found.</p>;

  const lines = await db
    .select({
      id: payrollLines.id,
      employeeCode: employees.employeeCode,
      fullName: employees.fullName,
      basicSalary: payrollLines.basicSalary,
      workingDays: payrollLines.workingDays,
      presentDays: payrollLines.presentDays,
      absentDays: payrollLines.absentDays,
      proratedBasic: payrollLines.proratedBasic,
      allowances: payrollLines.allowances,
      employeeId: payrollLines.employeeId,
      deductions: payrollLines.deductions,
      advanceRecovered: payrollLines.advanceRecovered,
      benefitsAmount: payrollLines.benefitsAmount,
      incentives: payrollLines.incentives,
      incentivesDetail: payrollLines.incentivesDetail,
      grossPay: payrollLines.grossPay,
      tdsAmount: payrollLines.tdsAmount,
      tdsDetail: payrollLines.tdsDetail,
      netPay: payrollLines.netPay,
      overpaidAdjusted: payrollLines.overpaidAdjusted,
      employeeRetirement: payrollLines.employeeRetirement,
      employerRetirement: payrollLines.employerRetirement,
      retirementDetail: payrollLines.retirementDetail,
    })
    .from(payrollLines)
    .innerJoin(employees, eq(employees.id, payrollLines.employeeId))
    .where(eq(payrollLines.payrollRunId, runId));

  const sum = (f: (l: (typeof lines)[number]) => number) => Math.round(lines.reduce((s, l) => s + f(l), 0) * 100) / 100;
  const totalNet = sum((l) => Number(l.netPay));
  // Money already paid that no advance covers: shown only when someone has some, with what is then left to pay.
  const draftAdjusted = run.status === "finalized" ? null : await draftOverpaidAdjustments(session.tenantId, run);
  const alreadyPaid = (l: (typeof lines)[number]) => (draftAdjusted ? draftAdjusted.get(l.id) ?? 0 : Number(l.overpaidAdjusted));
  const toPay = (l: (typeof lines)[number]) => Math.max(Math.round((Number(l.netPay) - alreadyPaid(l)) * 100) / 100, 0);
  const showAdjusted = lines.some((l) => alreadyPaid(l) > 0);
  const totalGross = sum((l) => Number(l.grossPay));
  const totalTds = sum((l) => Number(l.tdsAmount));
  const totalEmployerRetirement = sum((l) => Number(l.employerRetirement));
  const totalEmployeeDeductions = sum((l) => Number(l.deductions) + Number(l.employeeRetirement) + Number(l.tdsAmount) + Number(l.advanceRecovered));
  // Why a contribution was not taken (no registration number, no rules published, a CIT ceiling), kept on the line when the run was calculated.
  const retirementNotes = lines.flatMap((l) => ((l.retirementDetail as { warnings?: string[] } | null)?.warnings ?? []).map((w) => `${l.fullName}: ${w}`));
  const unverifiedRules = lines.some((l) => (l.retirementDetail as { rulesVerified?: boolean | null } | null)?.rulesVerified === false);
  const workingOf = (l: (typeof lines)[number]) => (l.tdsDetail as TdsWorking | null) ?? null;
  const slabsMissing = lines.some((l) => workingOf(l)?.missing === "slabs");
  const assumedStatus = lines.filter((l) => workingOf(l)?.classAssumed).length;
  const hasAdvances = lines.some((l) => Number(l.advanceRecovered) > 0);
  const recoveries = hasAdvances ? await getRunRecoveryBreakdown(session.tenantId, run) : [];
  const nameOf = new Map(lines.map((l) => [l.employeeId, l.fullName]));
  const adjustments = await listRunAdjustments(session.tenantId, run);
  const incentiveRounds = await roundsForMonth(session.tenantId, { calendarSystem: run.calendarSystem, year: run.year, month: run.month });
  // Benefits no longer exist as a setting; the column is shown only for runs made while they did.
  const showBenefits = lines.some((l) => Number(l.benefitsAmount) > 0);
  // Unmarked days count as present: say so when nobody has checked this month's attendance.
  const attendanceChecked = run.status === "finalized" ? true : Boolean((await attendanceCheckedFor(session.tenantId, run.calendarSystem === "BS" ? "BS" : "AD", run.year, run.month)).checked);
  const inRun = new Set(lines.map((l) => l.employeeId));
  const leftOut = new Set(run.excludedEmployeeIds);
  const everyone = await db.select().from(employees).where(eq(employees.tenantId, session.tenantId)).orderBy(asc(employees.employeeCode));
  const notInRun = everyone
    .filter((e) => !inRun.has(e.id))
    .map((e) => ({ id: e.id, name: e.fullName, code: e.employeeCode, reason: leftOut.has(e.id) ? null : whyNotInRun(e, run.periodStart, run.periodEnd) }))
    // Someone who left long ago is not worth listing; people who could be in the run, or were left out on purpose, are.
    .filter((p) => p.reason === null || !/before this period starts/.test(p.reason));
  const canChangePeople = run.status !== "finalized" && can(session, "payroll", "edit") && can(session, "payroll", "create");
  const canAdjust = run.status !== "finalized" && can(session, "payroll", "edit") && can(session, "payroll", "create");

  // The same columns as the table on screen, for the Excel download.
  const sheetColumns: Column[] = [
    { key: "code", label: "Code" },
    { key: "name", label: "Employee" },
    { key: "basic", label: "Basic Salary", numeric: true },
    { key: "workingDays", label: "Working Days", numeric: true },
    { key: "present", label: "Present", numeric: true },
    { key: "absent", label: "Absent", numeric: true },
    { key: "prorated", label: "Prorated Basic", numeric: true },
    { key: "allowances", label: "Allowances", numeric: true },
    { key: "incentives", label: "Incentives", numeric: true },
    ...(showBenefits ? [{ key: "benefits", label: "Benefits", numeric: true }] : []),
    { key: "deductions", label: "Deductions", numeric: true },
    { key: "gross", label: "Gross Pay", numeric: true },
    { key: "retirement", label: "SSF / PF / CIT", numeric: true },
    { key: "tds", label: "TDS", numeric: true },
    { key: "advance", label: "Advance Recovered", numeric: true },
    { key: "net", label: "Net Pay", numeric: true },
    ...(showAdjusted ? [{ key: "overpaid", label: "Overpaid earlier", numeric: true }, { key: "toPay", label: "To Pay", numeric: true }] : []),
    { key: "employer", label: "Employer contribution", numeric: true },
  ];
  const sheetRows = lines.map((l) => ({
    code: l.employeeCode,
    name: l.fullName,
    basic: Number(l.basicSalary),
    workingDays: Number(l.workingDays),
    present: Number(l.presentDays),
    absent: Number(l.absentDays),
    prorated: Number(l.proratedBasic),
    allowances: Number(l.allowances),
    incentives: Number(l.incentives),
    ...(showBenefits ? { benefits: Number(l.benefitsAmount) } : {}),
    deductions: Number(l.deductions),
    gross: Number(l.grossPay),
    retirement: Number(l.employeeRetirement),
    tds: Number(l.tdsAmount),
    advance: Number(l.advanceRecovered),
    net: Number(l.netPay),
    ...(showAdjusted ? { overpaid: alreadyPaid(l), toPay: toPay(l) } : {}),
    employer: Number(l.employerRetirement),
  }));
  // Days are not added up; every money column is.
  const notSummed = new Set(["workingDays", "present", "absent"]);
  const sheetTable: ReportTable = {
    columns: sheetColumns,
    rows: sheetRows,
    totals: {
      name: "Total",
      ...Object.fromEntries(sheetColumns.filter((c) => c.numeric && !notSummed.has(c.key)).map((c) => [c.key, Math.round(sheetRows.reduce((s, r) => s + (Number((r as Record<string, string | number>)[c.key]) || 0), 0) * 100) / 100])),
    },
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-start gap-3">
          <BackButton href="/payroll/salary-sheet" label="Back to the salary sheet" className="mt-0.5 print:hidden" />
          <div>
            <h1 className="text-[22px] font-semibold leading-7 tracking-tight text-ink">
              {payrollPeriodLabel(run)}
            </h1>
            <p className="text-sm text-gray-500">
              <D value={run.periodStart} /> – <D value={run.periodEnd} />
            </p>
          </div>
        </div>
        <RunStatusControls runId={run.id} canDelete={can(session, "payroll", "delete")} status={run.status} month={run.month} year={run.year} calendar={run.calendarSystem === "BS" ? "BS" : "AD"} slabsMissing={slabsMissing} />
      </div>

      {!attendanceChecked && (
        <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Attendance for this month has not been marked as checked, so every day nobody marked counts as present.{" "}
          <Link href={`/payroll/attendance?y=${run.year}&m=${run.month}`} className="font-medium underline">
            Check attendance
          </Link>
        </p>
      )}
      {slabsMissing && <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">Salary-tax slabs are not set for this fiscal year, so no TDS was taken in this run. Once the platform administrator has published them, recalculate the run.</p>}
      {assumedStatus > 0 && <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{assumedStatus} employee{assumedStatus === 1 ? " has" : "s have"} no tax status, so the Single slabs were used. Choose Single or Couple on the employee&apos;s profile, then recalculate.</p>}

      {unverifiedRules && <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">The retirement contribution rates used in this run have not been confirmed against current law yet. Check them with your platform administrator before relying on it.</p>}
      {retirementNotes.length > 0 && (
        <div className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-medium">Retirement contributions to check:</p>
          <ul className="list-disc pl-5">
            {retirementNotes.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <StatStrip
        items={[
          { label: "Employees", value: lines.length },
          { label: "Gross salary", value: totalGross.toFixed(2) },
          { label: "Employee deductions", value: totalEmployeeDeductions.toFixed(2) },
          { label: "Remuneration tax", value: totalTds.toFixed(2) },
          { label: "Net salary payable", value: totalNet.toFixed(2) },
          { label: "Employer contributions", value: totalEmployerRetirement.toFixed(2) },
          { label: "Employer payroll cost", value: (totalGross + totalEmployerRetirement).toFixed(2) },
        ]}
      />

      <IncentivesPanel rounds={incentiveRounds} locked={run.status === "finalized"} />

      <AdjustmentsPanel runId={run.id} canAdjust={canAdjust} employees={lines.map((l) => ({ id: l.employeeId, name: l.fullName }))} adjustments={adjustments} />

      {lines.length > 0 && (
        <div className="flex justify-end">
          <ReportActions table={sheetTable} title={`Salary sheet ${payrollPeriodLabel(run)}`} filename={`salary-sheet-${payrollPeriodLabel(run).replace(/\s+/g, "-").toLowerCase()}`} />
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
            <tr>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Employee</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Basic Salary</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Working Days</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Present</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Absent</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Prorated Basic</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Allowances</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Incentives</th>
              {showBenefits && <th className="px-3 py-2 font-medium whitespace-nowrap">Benefits</th>}
              <th className="px-3 py-2 font-medium whitespace-nowrap">Deductions</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Gross Pay</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">SSF / PF / CIT</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">TDS</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Advance Recovered</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">Net Pay</th>
              {showAdjusted && <th className="px-3 py-2 font-medium whitespace-nowrap">Overpaid earlier</th>}
              {showAdjusted && <th className="px-3 py-2 font-medium whitespace-nowrap">To Pay</th>}
              <th className="px-3 py-2 font-medium whitespace-nowrap">Employer contribution</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id} className="border-b border-line transition-colors hover:bg-hover">
                <td className="px-3 py-2 whitespace-nowrap">
                  <span className="font-mono text-xs text-gray-500">{l.employeeCode}</span> {l.fullName}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">{Number(l.basicSalary).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{Number(l.workingDays).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{Number(l.presentDays).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{Number(l.absentDays).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{Number(l.proratedBasic).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{Number(l.allowances).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap" title={((l.incentivesDetail ?? []) as { name: string; amount: number }[]).map((i) => `${i.name}: ${i.amount.toFixed(2)}`).join(", ") || undefined}>
                  {Number(l.incentives).toFixed(2)}
                </td>
                {showBenefits && <td className="px-3 py-2 whitespace-nowrap">{Number(l.benefitsAmount).toFixed(2)}</td>}
                <td className="px-3 py-2 whitespace-nowrap">{Number(l.deductions).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap font-medium">{Number(l.grossPay).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{Number(l.employeeRetirement).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  <TdsCell amount={Number(l.tdsAmount)} working={workingOf(l)} title={l.fullName} />
                </td>
                <td className="px-3 py-2 whitespace-nowrap">{Number(l.advanceRecovered).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap font-medium">{Number(l.netPay).toFixed(2)}</td>
                {showAdjusted && <td className="px-3 py-2 whitespace-nowrap">{alreadyPaid(l).toFixed(2)}</td>}
                {showAdjusted && <td className="px-3 py-2 whitespace-nowrap font-medium">{toPay(l).toFixed(2)}</td>}
                <td className="px-3 py-2 whitespace-nowrap text-ink-2">{Number(l.employerRetirement).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap text-right">
                  <Link href={`/payroll/payslips/${l.id}`} className="text-xs text-accent hover:underline">
                    Payslip
                  </Link>
                  {canChangePeople && <LeaveOutButton runId={run.id} employeeId={l.employeeId} name={l.fullName} />}
                </td>
              </tr>
            ))}
            {lines.length === 0 && (
              <tr>
                <td colSpan={(showBenefits ? 17 : 16) + (showAdjusted ? 2 : 0)} className="px-4 py-6 text-center text-gray-400">
                  No lines in this run
                </td>
              </tr>
            )}
          </tbody>
          {lines.length > 0 && (
            <tfoot>
              <tr className="border-t border-gray-200 bg-gray-50 font-medium">
                <td colSpan={showBenefits ? 10 : 9} className="px-3 py-2 text-right">
                  Total
                </td>
                <td className="px-3 py-2 whitespace-nowrap">{sum((l) => Number(l.grossPay)).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{sum((l) => Number(l.employeeRetirement)).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{sum((l) => Number(l.tdsAmount)).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{sum((l) => Number(l.advanceRecovered)).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{totalNet.toFixed(2)}</td>
                {showAdjusted && <td className="px-3 py-2">{sum(alreadyPaid).toFixed(2)}</td>}
                {showAdjusted && <td className="px-3 py-2">{sum(toPay).toFixed(2)}</td>}
                <td className="px-3 py-2 text-ink-2">{totalEmployerRetirement.toFixed(2)}</td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <NotInRunPanel runId={run.id} people={notInRun} canEdit={canChangePeople} />

      {recoveries.length > 0 && (
        <div className="rounded-lg border border-gray-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-gray-900">Staff advances {run.status === "finalized" ? "recovered in" : "to be recovered in"} this run</h2>
          <table className="mt-2 w-full text-sm">
            <thead className="text-left text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
              <tr>
                <th className="py-1 pr-3 font-medium">Employee</th>
                <th className="py-1 pr-3 font-medium">Advance date</th>
                <th className="py-1 pr-3 font-medium">Taken against</th>
                <th className="py-1 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody>
              {recoveries.map((r, i) => (
                <tr key={i} className="border-b border-line transition-colors hover:bg-hover">
                  <td className="py-1 pr-3">{nameOf.get(r.employeeId)}</td>
                  <td className="py-1 pr-3"><D value={r.advanceDate} /></td>
                  <td className="py-1 pr-3">{payrollPeriodLabel({ calendarSystem: r.forCalendar, month: r.forMonth, year: r.forYear })}</td>
                  <td className="py-1 text-right">{r.amount.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}    </div>
  );
}
