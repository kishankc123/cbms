import { cookies } from "next/headers";
import { todayIso, type CalendarSystem } from "@/lib/calendar";
import { getActiveFiscalYear } from "@/lib/fiscal";
import { yearViewOf } from "@/lib/fiscal-view";
import type { ListView } from "@/lib/list-scope";
import { PAGE_SIZE_COOKIE } from "@/lib/paging";

/** What every paged list starts from: the fiscal year picked in the top bar, and the rows per page this browser remembers. */
export async function getListView(session: { tenantId: string; calendar: CalendarSystem }): Promise<{ view: ListView; yearCode: string | null; savedSize: string | undefined }> {
  const [active, jar] = await Promise.all([getActiveFiscalYear(session.tenantId), cookies()]);
  const year = yearViewOf(active);
  return { view: { year, calendar: session.calendar, today: todayIso() }, yearCode: year?.code ?? null, savedSize: jar.get(PAGE_SIZE_COOKIE)?.value };
}
