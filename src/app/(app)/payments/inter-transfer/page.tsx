import { guardView } from "@/components/page-guard";
import Link from "next/link";
import { requireTenantSession } from "@/lib/session";
import { listInterTransfers, getTransferFormOptions } from "./actions";
import { TransfersTable } from "./transfers-table";
import { getActiveFiscalYear } from "@/lib/fiscal";
import { yearViewOf } from "@/lib/fiscal-view";
import { PageHeader } from "@/components/ui/page-header";

export default async function InterTransferPage() {
  const denied = await guardView("payments");
  if (denied) return denied;
  const session = await requireTenantSession();
  // The list opens on the fiscal year picked in the top bar.
  const year = yearViewOf(await getActiveFiscalYear(session.tenantId));
  const [rows, options] = await Promise.all([listInterTransfers({ from: year?.from, to: year?.to }), getTransferFormOptions()]);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between">
        <PageHeader title="Inter-Transfer" description="Transfer funds between your cash and bank accounts" />
        <Link href="/payments/inter-transfer/new" className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50">
          + New Transfer
        </Link>
      </div>
      <TransfersTable key={year?.from ?? "all"} initialRows={rows} options={options} initialFrom={year?.from ?? ""} initialTo={year?.to ?? ""} />
    </div>
  );
}
