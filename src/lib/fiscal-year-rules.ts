import { bsFiscalYearOf, formatDate, type CalendarSystem } from "@/lib/calendar";

// The rules about fiscal years that need no database: when one may be closed, and which dates fall in a year that was never added.

type Year = { code: string; startDate: string; endDate: string; status: string };

/** Why a year can't be closed yet: it hasn't ended, or an earlier year is still open. Empty when neither holds. `today` on the last day is still too early. */
export function closingBlockers(year: Year, years: Year[], today: string, calendar: CalendarSystem): string[] {
  const blockers: string[] = [];
  if (today <= year.endDate) blockers.push(`Fiscal year ${year.code} runs until ${formatDate(year.endDate, calendar, "long")}. It can be closed from the next day.`);
  const open = years.filter((y) => y.startDate < year.startDate && y.status !== "closed").sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  if (open.length > 0) blockers.push(`Close the earlier fiscal year${open.length === 1 ? "" : "s"} first: ${open.map((y) => y.code).join(", ")}.`);
  return blockers;
}

/**
 * The fiscal years, by name, that these dates fall in and that haven't been added in Settings. An organization that has added none at all is only told about
 * dates outside the year today is in, so it isn't asked about every entry it makes.
 */
export function yearsNotAdded(dates: string[], added: Pick<Year, "startDate" | "endDate">[], today: string): { code: string; firstDate: string }[] {
  const current = added.length === 0 ? bsFiscalYearOf(today) : null;
  const known = current ? [{ startDate: current.from, endDate: current.to }] : added;
  const found = new Map<string, string>();
  for (const date of [...new Set(dates)].filter(Boolean).sort()) {
    if (known.some((y) => y.startDate <= date && date <= y.endDate)) continue;
    const code = bsFiscalYearOf(date)?.label ?? date.slice(0, 4);
    if (!found.has(code)) found.set(code, date);
  }
  return [...found].map(([code, firstDate]) => ({ code, firstDate }));
}
