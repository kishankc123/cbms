import { monthNames, monthRange, ymdOf, type CalendarSystem } from "@/lib/calendar";

/** One month of a list: its first day (how it is picked), name, number of records and their total. */
export type MonthTotal = { key: string; label: string; count: number; total: number };

/**
 * Daily figures gathered into the months of the organization's own calendar, newest first. Only months with records are
 * listed. `withYear` adds the year to the name, for a list that covers more than one year.
 */
export function monthTotals(days: { date: string; count: number; total: number }[], calendar: CalendarSystem, withYear: boolean): MonthTotal[] {
  const months = new Map<string, MonthTotal>();
  for (const d of days) {
    const key = monthRange(calendar, d.date).from;
    let m = months.get(key);
    if (!m) {
      const cal: CalendarSystem = ymdOf(calendar, key) ? calendar : "AD";
      const { year, month } = ymdOf(cal, key)!;
      const name = monthNames(cal)[month - 1];
      months.set(key, (m = { key, label: withYear ? `${name} ${year}` : name, count: 0, total: 0 }));
    }
    m.count += d.count;
    m.total += d.total;
  }
  return [...months.values()].sort((a, b) => (a.key < b.key ? 1 : -1));
}

/** A figure short enough for a small space: 1,764,300 is "17.6 lakh", 78,206,721 is "7.8 crore". Below a lakh it is shown whole. */
export function shortAmount(n: number): string {
  const size = Math.abs(n);
  if (size >= 9_995_000) return `${(n / 10_000_000).toFixed(1)} crore`;
  if (size >= 100_000) return `${(n / 100_000).toFixed(1)} lakh`;
  return Math.round(n).toLocaleString("en-US");
}
