import { monthRange, presetRange, type CalendarSystem, type DateRange } from "@/lib/calendar";

/**
 * The dates an account ledger opens on. A ledger can be very long, so with no dates given it opens on this month so far (the last month of the fiscal year picked
 * in the top bar when that year is over, its first month when it has not begun). Dates in the link are kept: a report that links here shows its own period, and
 * one that gives only the end date gets everything in the fiscal year up to it.
 */
export function ledgerRange(asked: { from: string | null; to: string | null }, year: DateRange | null, yearDefault: DateRange, calendar: CalendarSystem, today: string): DateRange {
  if (!asked.from && !asked.to) {
    if (!year || (year.from <= today && today <= year.to)) return presetRange("this_month", calendar, today);
    const month = monthRange(calendar, today > year.to ? year.to : year.from);
    return { from: month.from < year.from ? year.from : month.from, to: month.to > year.to ? year.to : month.to };
  }
  const to = asked.to ?? yearDefault.to;
  const from = asked.from ?? yearDefault.from;
  return { from: from > to ? to : from, to };
}
