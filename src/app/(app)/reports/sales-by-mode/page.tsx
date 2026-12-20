import { guardView } from "@/components/page-guard";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { customers, tenants } from "@/db/schema";
import { requireTenantSession } from "@/lib/session";
import { presetRange, todayIso, validateADDate } from "@/lib/calendar";
import { getFiscalRange } from "@/lib/fiscal";
import { salesByMode } from "@/lib/ledger/sales-by-mode";
import { BackButton } from "@/components/ui/back-button";
import { PageHeader } from "@/components/ui/page-header";
import { SalesByModeView } from "./sales-by-mode-view";

const asIso = (v: string | string[] | undefined) => (typeof v === "string" && validateADDate(v) ? v : null);
const isId = (v: string | string[] | undefined): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

export default async function SalesByModePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const denied = await guardView("report:sales-by-mode");
  if (denied) return denied;
  const session = await requireTenantSession();
  const sp = await searchParams;
  const today = todayIso();
  const fiscal = await getFiscalRange(session.tenantId);
  const month = presetRange("this_month", session.calendar, today, fiscal);
  let from = asIso(sp.from) ?? month.from;
  const to = asIso(sp.to) ?? month.to;
  if (from > to) from = to;
  const customerId = isId(sp.customer) ? sp.customer : null;

  const [data, customerList, [tenant]] = await Promise.all([
    salesByMode(session.tenantId, from, to, customerId),
    db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.tenantId, session.tenantId)).orderBy(asc(customers.name)),
    db.select({ name: tenants.companyName }).from(tenants).where(eq(tenants.id, session.tenantId)).limit(1),
  ]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 print:hidden">
        <BackButton href="/reports" label="Back to Reports" />
        <PageHeader title="Sales by Payment Mode" className="!mb-0" />
      </div>
      <SalesByModeView key={`${from}:${to}:${customerId ?? ""}`} data={data} from={from} to={to} today={today} fiscal={fiscal} calendar={session.calendar} company={tenant?.name ?? ""} customers={customerList} customerId={customerId} />
    </div>
  );
}
