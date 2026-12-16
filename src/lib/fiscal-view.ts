import type { ActiveFiscalYear } from "@/lib/fiscal";
import type { DateRange } from "@/lib/calendar";

// What the fiscal year picked in the top bar means for a list of transactions. Pure, so it can be tested on its own.

/** The picked fiscal year as a range, or null when "All Fiscal Years" is picked (nothing is left out). */
export type YearView = (DateRange & { code: string }) | null;

export function yearViewOf(active: ActiveFiscalYear): YearView {
  return "allTime" in active ? null : { from: active.startDate, to: active.endDate, code: active.code };
}

/** The rows dated in the picked year, and how many are left out because they belong to another year. Both end days count as in the year. */
export function splitByYear<T>(rows: T[], dateOf: (row: T) => string, view: YearView): { rows: T[]; hidden: number } {
  if (!view) return { rows, hidden: 0 };
  const shown = rows.filter((r) => dateOf(r) >= view.from && dateOf(r) <= view.to);
  return { rows: shown, hidden: rows.length - shown.length };
}

/** For a screen that opens on the current month: the whole picked year instead, when today is not in it. Null = keep the current month. */
export function yearInsteadOfMonth(view: YearView, today: string): NonNullable<YearView> | null {
  return view && (today < view.from || today > view.to) ? view : null;
}
