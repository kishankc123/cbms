"use client";

import { createContext, useCallback, useContext } from "react";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useCalendar } from "@/components/calendar/calendar-provider";
import { formatDate, todayIso } from "@/lib/calendar";
import { yearsNotAdded } from "@/lib/fiscal-year-rules";

type Added = { startDate: string; endDate: string }[];
const FiscalYearsContext = createContext<Added | null>(null);

/** Makes the organization's added fiscal years available to the entry forms (set once in the app layout). */
export function FiscalYearsProvider({ years, children }: { years: Added; children: React.ReactNode }) {
  return <FiscalYearsContext.Provider value={years}>{children}</FiscalYearsContext.Provider>;
}

/**
 * Asks before something is saved on a date in a fiscal year that hasn't been added (often a mistyped year). It never blocks: yes carries on.
 *
 *   const confirmYear = useConfirmYear();
 *   if (!(await confirmYear(invoiceDate))) return;
 */
export function useConfirmYear() {
  const years = useContext(FiscalYearsContext);
  const ask = useConfirm();
  const calendar = useCalendar();
  return useCallback(
    async (dates: string | string[]): Promise<boolean> => {
      if (!years) return true;
      const missing = yearsNotAdded(Array.isArray(dates) ? dates : [dates], years, todayIso());
      if (missing.length === 0) return true;
      const where = missing.map((m) => `${formatDate(m.firstDate, calendar, "long")} is in fiscal year ${m.code}, which hasn't been added.`).join("\n");
      return ask(`${where}\n\nCheck the date. If it is right, you can save now and add the year later in Settings > Fiscal years.`, { title: "Is this date right?", confirmLabel: "Save anyway", cancelLabel: "Go back" });
    },
    [years, ask, calendar]
  );
}
