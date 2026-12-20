import { AccessLink } from "@/components/access";
import { salesByMode } from "@/lib/ledger/sales-by-mode";
import { addUp, panelRows, type PanelRow } from "@/lib/ledger/sales-by-mode-rules";
import { money } from "./cash-sections";

const BAR: Record<PanelRow["kind"], string> = {
  money: "bg-accent",
  adjusted: "bg-[var(--text-2)]",
  returned: "bg-[var(--text-2)]",
  unknown: "bg-[var(--text-2)]",
  unpaid: "bg-[var(--warning)]",
};

const card = "rounded-lg border border-line bg-surface p-4";
const heading = <h2 className="text-sm font-semibold text-ink">How sales were paid</h2>;

export function SalesPaidPlaceholder() {
  return (
    <section className={card} aria-busy="true">
      {heading}
      <p className="mt-1 text-xs text-ink-2">Working out how sales were paid…</p>
    </section>
  );
}

/** How the sales of the dashboard's dates were paid, up to today: the same figures as the Sales by Payment Mode report. */
export async function SalesPaidPanel({ tenantId, from, to, qs }: { tenantId: string; from: string; to: string; qs: string }) {
  const href = `/reports/sales-by-mode?${qs}`;
  // A failure here must not take the rest of the dashboard with it.
  const data = await salesByMode(tenantId, from, to).catch((e) => {
    console.error("Dashboard: how sales were paid could not be worked out", e);
    return null;
  });
  const total = data ? addUp(data.invoices, "today") : null;
  const rows = total ? panelRows(total) : [];
  const biggest = Math.max(...rows.map((r) => r.amount), 0.01);

  return (
    <section className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        {heading}
        <AccessLink hideIfBlocked href={href} className="text-xs font-medium text-accent-text hover:underline">
          See full report →
        </AccessLink>
      </div>
      {!total ? (
        <p className="mt-1 text-[13px] text-ink-2">Couldn&apos;t work out how sales were paid just now. Reload the page to try again.</p>
      ) : total.count === 0 ? (
        <p className="mt-1 text-[13px] text-ink-2">No sales invoices are dated in this period.</p>
      ) : (
        <>
          <p className="mt-0.5 text-xs text-ink-2">
            {total.count} {total.count === 1 ? "invoice" : "invoices"}, <span className="tnum">{money(total.invoiced)}</span> with VAT. Payments counted up to today.
          </p>
          <ul className="mt-3 space-y-1">
            {rows.map((r) => (
              // On a phone the bar sits under the name and the amount.
              <li key={`${r.kind}:${r.label}`} className="grid grid-cols-[minmax(0,1fr)_auto_3.5rem] items-center gap-x-3 gap-y-1 py-1 text-[13px] sm:grid-cols-[11rem_minmax(0,1fr)_9rem_3.5rem]">
                <span className={`truncate ${r.kind === "unpaid" ? "font-medium text-[var(--warning-text)]" : "text-ink"}`}>{r.label}</span>
                <span className="order-last col-span-3 h-2.5 overflow-hidden rounded bg-surface-2 sm:order-none sm:col-span-1" aria-hidden="true">
                  {r.amount > 0.004 && <span className={`block h-full rounded ${BAR[r.kind]}`} style={{ width: `${Math.max((r.amount / biggest) * 100, 1)}%` }} />}
                </span>
                <span className={`tnum text-right font-medium ${r.kind === "unpaid" ? "text-[var(--warning-text)]" : "text-ink"}`}>{money(r.amount)}</span>
                <span className="tnum text-right text-xs text-ink-2">{total.invoiced > 0.004 ? `${((r.amount / total.invoiced) * 100).toFixed(1)}%` : ""}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-ink-2">Invoice totals include VAT, so this will not match the Revenue card.</p>
        </>
      )}
    </section>
  );
}
