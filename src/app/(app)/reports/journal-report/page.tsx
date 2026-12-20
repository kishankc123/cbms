import { guardView } from "@/components/page-guard";
import { requireTenantSession } from "@/lib/session";
import { journalReport } from "@/lib/ledger/reports";
import { validateADDate } from "@/lib/calendar";
import { getFiscalRange, getActiveFiscalYear, fiscalYearDefaultRange } from "@/lib/fiscal";
import { JournalReportView } from "./journal-report-view";
import { BackButton } from "@/components/ui/back-button";
import { PageHeader } from "@/components/ui/page-header";

const asIso = (v: string | string[] | undefined) => (typeof v === "string" && validateADDate(v) ? v : null);
const asStr = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

export default async function JournalReportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const denied = await guardView("report:journal-report");
  if (denied) return denied;
  const session = await requireTenantSession();
  const sp = await searchParams;
  const [fiscal, activeFiscalYear] = await Promise.all([getFiscalRange(session.tenantId), getActiveFiscalYear(session.tenantId)]);
  const dflt = fiscalYearDefaultRange(activeFiscalYear, session.calendar);
  let from = asIso(sp.from) ?? dflt.from;
  const to = asIso(sp.to) ?? dflt.to;
  if (from > to) from = to;
  const sourceType = asStr(sp.type);
  const search = asStr(sp.q);

  const { entries, truncated } = await journalReport(session.tenantId, new Date(from + "T00:00:00Z"), new Date(to + "T00:00:00Z"), {
    sourceType: sourceType || undefined,
    search: search || undefined,
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <BackButton href="/reports" label="Back to Reports" />
        <PageHeader title="Journal Report" className="!mb-0" />
      </div>
      <JournalReportView entries={entries} truncated={truncated} from={from} to={to} fiscal={fiscal} sourceType={sourceType} search={search} />
    </div>
  );
}
