"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FileSpreadsheet, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { ReportFilter } from "@/components/calendar/report-filter";
import { formatDate, type CalendarSystem, type DateRange } from "@/lib/calendar";
import { formatMoney } from "@/lib/ledger/daybook-export";
import type { SalesByMode } from "@/lib/ledger/sales-by-mode";
import { addUp, amountIn, groupByPeriod, modeColumns, partsFor, unpaidOf, type Basis, type Column, type Figures, type Grain, type ReportInvoice } from "@/lib/ledger/sales-by-mode-rules";

const th = "border-b border-line bg-app px-2.5 py-1.5 text-xs font-medium text-ink-2 whitespace-nowrap";
const td = "border-b border-line px-2.5 py-1.5 whitespace-nowrap";
const card = "rounded-lg border border-line bg-surface p-4";

const BASIS: { key: Basis; label: string }[] = [
  { key: "today", label: "Up to today" },
  { key: "sale", label: "On the day of sale" },
];
const GRAINS: { key: Grain; label: string }[] = [
  { key: "day", label: "Day" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
];

type Heading = { column: Column; label: string };
const same = (a: Column, b: Column) => a.type === b.type && (a.type !== "mode" || (b.type === "mode" && a.label === b.label));
const figureOf = (f: Figures, c: Column) => (c.type === "mode" ? (f.modes[c.label] ?? 0) : f[c.type]);
const show = (n: number) => (Math.abs(n) < 0.005 ? "–" : formatMoney(n));

function Switch<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: { key: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-ink-2">{name}</span>
      <div className="inline-flex rounded-md border border-line bg-surface-2 p-0.5 text-xs" role="group" aria-label={name}>
        {options.map((o) => (
          <button key={o.key} type="button" aria-pressed={o.key === value} onClick={() => onChange(o.key)} className={`rounded px-2.5 py-1 transition-colors ${o.key === value ? "bg-surface font-medium text-ink shadow-[var(--shadow-sm)]" : "text-ink-2 hover:text-ink"}`}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SalesByModeView({ data, from, to, today, fiscal, calendar, company, customers, customerId }: { data: SalesByMode; from: string; to: string; today: string; fiscal: DateRange | null; calendar: CalendarSystem; company: string; customers: { id: string; name: string }[]; customerId: string | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const toast = useToast();
  const [basis, setBasis] = useState<Basis>("today");
  const [grain, setGrain] = useState<Grain>("week");
  // The figure whose invoices are listed: a column, for one row of the table or for the whole period.
  const [picked, setPicked] = useState<{ row: string | null; column: Column } | null>(null);
  const [busy, setBusy] = useState(false);

  const total = addUp(data.invoices, basis);
  const modes = modeColumns(total);
  const headings: Heading[] = [
    ...modes.map((m): Heading => ({ column: { type: "mode", label: m }, label: m })),
    ...(total.adjusted > 0.004 ? [{ column: { type: "adjusted" } as Column, label: "Advance or adjusted" }] : []),
    ...(total.returned > 0.004 ? [{ column: { type: "returned" } as Column, label: "Returned" }] : []),
    ...(total.unknown > 0.004 ? [{ column: { type: "unknown" } as Column, label: "How paid not recorded" }] : []),
    { column: { type: "unpaid" }, label: "Unpaid" },
  ];
  const all: Heading[] = [{ column: { type: "invoiced" }, label: "Invoiced" }, ...headings];
  const rows = groupByPeriod(data.invoices, grain, calendar, { from, to }).map((r) => ({ ...r, figures: addUp(r.invoices, basis) }));

  const date = (iso: string) => formatDate(iso, calendar, "long");
  const period = `${date(from)} – ${date(to)}`;
  const basisNote = basis === "today" ? `Payments counted up to ${date(today)}.` : "Only what was taken when each invoice was entered. Everything else shows as unpaid.";
  const customerName = customers.find((c) => c.id === customerId)?.name ?? null;
  const share = (n: number) => (total.invoiced > 0.004 ? `${((n / total.invoiced) * 100).toFixed(1)}%` : "");

  const pickedRow = picked?.row ? rows.find((r) => r.key === picked.row) : undefined;
  const listed = picked && (!picked.row || pickedRow) ? (pickedRow?.invoices ?? data.invoices).filter((i) => Math.abs(amountIn(i, picked.column, basis)) > 0.004) : null;
  const pickedLabel = picked ? (all.find((h) => same(h.column, picked.column))?.label ?? "") : "";

  const describe = (inv: ReportInvoice, skip?: Column) => {
    const bits = partsFor(inv, basis)
      .filter((p) => !(skip && ((skip.type === "mode" && p.kind === "money" && p.label === skip.label) || skip.type === p.kind)))
      .map((p) => (p.kind === "unknown" ? `How paid not recorded ${formatMoney(p.amount)}` : `${p.label} ${formatMoney(p.amount)} (${formatDate(p.date, calendar, "short")})`));
    const unpaid = unpaidOf(inv, basis);
    if (unpaid > 0.004 && skip?.type !== "unpaid") bits.push(`Unpaid ${formatMoney(unpaid)}`);
    return bits.join(", ");
  };

  function setCustomer(id: string) {
    const next = new URLSearchParams(params.toString());
    next.set("from", from);
    next.set("to", to);
    if (id) next.set("customer", id);
    else next.delete("customer");
    router.push(`${pathname}?${next.toString()}`);
  }

  async function excel() {
    setBusy(true);
    try {
      const XLSX = await import("xlsx");
      const title = [[company], ["Sales by Payment Mode"], [period + (customerName ? `, ${customerName}` : "")], [basisNote], []];
      const summary = [
        ...title,
        ["Invoices dated", ...all.map((h) => h.label)],
        ...rows.map((r) => [r.label, ...all.map((h) => figureOf(r.figures, h.column))]),
        ["Total", ...all.map((h) => figureOf(total, h.column))],
        ...(data.refunds.length > 0 ? [[], ["Paid back to customers in the period (not taken off the columns above)"], ...data.refunds.map((r) => [r.mode, r.amount])] : []),
      ];
      const invoices = [
        ...title,
        ["Date", "Invoice", "Customer", ...all.map((h) => h.label), "How it was paid"],
        ...data.invoices.map((i) => [date(i.date), i.number, i.customer, ...all.map((h) => amountIn(i, h.column, basis)), describe(i)]),
      ];
      const wb = XLSX.utils.book_new();
      for (const [name, body, widths] of [
        ["Summary", summary, [26, ...all.map(() => 16)]],
        ["Invoices", invoices, [16, 16, 28, ...all.map(() => 16), 60]],
      ] as const) {
        const ws = XLSX.utils.aoa_to_sheet(body as (string | number)[][]);
        ws["!cols"] = widths.map((wch) => ({ wch }));
        XLSX.utils.book_append_sheet(wb, ws, name);
      }
      XLSX.writeFile(wb, `Sales-by-mode-${company.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "Business"}-${from}_to_${to}.xlsx`);
    } catch {
      toast.error("Couldn't make the spreadsheet. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const cell = (rowKey: string | null, h: Heading, value: number, extra: string) => {
    const active = picked && picked.row === rowKey && same(picked.column, h.column);
    return (
      <td key={h.label} className={`${extra} tnum text-right ${active ? "bg-[var(--surface-muted-bg)]" : ""}`}>
        {Math.abs(value) < 0.005 ? (
          <span className="text-ink-2">–</span>
        ) : (
          <button type="button" className="tnum hover:underline" aria-label={`Show the invoices behind ${h.label} ${formatMoney(value)}`} onClick={() => setPicked(active ? null : { row: rowKey, column: h.column })}>
            {formatMoney(value)}
          </button>
        )}
      </td>
    );
  };

  return (
    <div className="space-y-4">
      <div className="print:hidden">
        <ReportFilter from={from} to={to} fiscal={fiscal}>
          <div>
            <label className="mb-1 block text-xs text-[var(--text-secondary)]" htmlFor="sales-mode-customer">
              Customer
            </label>
            <select id="sales-mode-customer" value={customerId ?? ""} onChange={(e) => setCustomer(e.target.value)} className="max-w-56 rounded border border-[var(--card-border)] bg-[var(--card-bg)] px-2 py-1.5 text-sm text-[var(--text-primary)]">
              <option value="">All customers</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </ReportFilter>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex flex-wrap items-center gap-4">
          <Switch name="Count payments" value={basis} options={BASIS} onChange={setBasis} />
          <Switch name="Group by" value={grain} options={GRAINS} onChange={(g) => (setGrain(g), setPicked(null))} />
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" icon={<FileSpreadsheet size={15} />} loading={busy} disabled={data.invoices.length === 0} onClick={excel}>
            Excel
          </Button>
          <Button size="sm" icon={<Printer size={15} />} onClick={() => window.print()}>
            Print
          </Button>
        </div>
      </div>

      <div id="sales-by-mode" className="space-y-4">
        <div>
          <p className="hidden text-lg font-semibold text-ink print:block">{company}: Sales by Payment Mode</p>
          <p className="text-sm text-ink-2">
            {period}
            {customerName ? `, ${customerName}` : ""}. {basisNote}
          </p>
        </div>

        {data.invoices.length === 0 ? (
          <p className={`${card} text-sm text-ink-2`}>No sales invoices are dated in this period.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              {all.map((h) => {
                const value = figureOf(total, h.column);
                const unpaid = h.column.type === "unpaid" && value > 0.004;
                return (
                  <button key={h.label} type="button" onClick={() => setPicked({ row: null, column: h.column })} className={`rounded-lg border p-3 text-left transition-colors hover:bg-hover ${unpaid ? "border-[var(--warning-border)] bg-[var(--warning-bg)]" : "border-line bg-surface"}`}>
                    <span className={`block text-xs ${unpaid ? "text-[var(--warning-text)]" : "text-ink-2"}`}>{h.label}</span>
                    <span className={`tnum block text-lg font-semibold ${unpaid ? "text-[var(--warning-text)]" : "text-ink"}`}>{formatMoney(value)}</span>
                    <span className="block text-xs text-ink-2">{h.column.type === "invoiced" ? `${total.count} ${total.count === 1 ? "invoice" : "invoices"}` : share(value)}</span>
                  </button>
                );
              })}
            </div>

            <section className={card}>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[13px]">
                  <thead>
                    <tr>
                      <th className={`${th} text-left`}>Invoices dated</th>
                      {all.map((h) => (
                        <th key={h.label} className={`${th} text-right`}>
                          {h.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.key}>
                        <td className={td}>{r.label}</td>
                        {all.map((h) => cell(r.key, h, figureOf(r.figures, h.column), td))}
                      </tr>
                    ))}
                    <tr className="font-semibold">
                      <td className="px-2.5 py-1.5">Total</td>
                      {all.map((h) => cell(null, h, figureOf(total, h.column), "px-2.5 py-1.5"))}
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>

            {picked && listed && (
              <section className={card}>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-ink">
                    {pickedLabel}, {pickedRow ? pickedRow.label : "whole period"}
                    <span className="ml-2 font-normal text-ink-2">
                      {listed.length} {listed.length === 1 ? "invoice" : "invoices"}
                    </span>
                  </h2>
                  <Button size="sm" variant="ghost" className="print:hidden" onClick={() => setPicked(null)}>
                    Close
                  </Button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[13px]">
                    <thead>
                      <tr>
                        <th className={`${th} text-left`}>Date</th>
                        <th className={`${th} text-left`}>Invoice</th>
                        <th className={`${th} text-left`}>Customer</th>
                        <th className={`${th} text-right`}>Invoice total</th>
                        {picked.column.type !== "invoiced" && <th className={`${th} text-right`}>{pickedLabel}</th>}
                        <th className={`${th} text-left`}>{picked.column.type === "invoiced" ? "How it was paid" : "Rest of the invoice"}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {listed.map((i) => (
                        <tr key={i.id}>
                          <td className={td}>{date(i.date)}</td>
                          <td className={td}>{i.number}</td>
                          <td className={td}>{i.customer}</td>
                          <td className={`${td} tnum text-right`}>{formatMoney(i.total)}</td>
                          {picked.column.type !== "invoiced" && <td className={`${td} tnum text-right font-medium`}>{formatMoney(amountIn(i, picked.column, basis))}</td>}
                          <td className="border-b border-line px-2.5 py-1.5 text-ink-2">
                            {picked.column.type !== "invoiced" && picked.column.type !== "unpaid"
                              ? [
                                  partsFor(i, basis)
                                    .filter((p) => (picked.column.type === "mode" ? p.kind === "money" && p.label === picked.column.label : p.kind === picked.column.type))
                                    .map((p) => (p.kind === "unknown" ? p.label : `${p.kind === "money" ? "Received" : p.label} ${formatDate(p.date, calendar, "short")}`))
                                    .join(", "),
                                  describe(i, picked.column),
                                ]
                                  .filter(Boolean)
                                  .join(". Also: ")
                              : describe(i, picked.column) || "–"}
                          </td>
                        </tr>
                      ))}
                      <tr className="font-semibold">
                        <td className="px-2.5 py-1.5" colSpan={3}>
                          Total
                        </td>
                        <td className="tnum px-2.5 py-1.5 text-right">{formatMoney(listed.reduce((s, i) => s + i.total, 0))}</td>
                        {picked.column.type !== "invoiced" && <td className="tnum px-2.5 py-1.5 text-right">{formatMoney(listed.reduce((s, i) => s + amountIn(i, picked.column, basis), 0))}</td>}
                        <td />
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )}

        {data.refunds.length > 0 && (
          <p className="rounded-md border border-line bg-app px-3 py-2 text-sm text-ink-2">
            Paid back to customers in this period: {data.refunds.map((r) => `${r.mode} ${show(r.amount)}`).join(", ")}. This is not taken off the columns above.
          </p>
        )}

        <details className="text-xs text-ink-2 print:hidden">
          <summary className="cursor-pointer select-none hover:text-ink">How these figures are worked out</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Invoices dated in the period, with VAT. Void invoices are left out. Each row adds up: invoiced = payment modes + advance or adjusted + returned + how paid not recorded + unpaid.</li>
            <li>How paid not recorded: the invoice is marked paid, but the books hold no payment, return or entry that shows how. This can happen with older records.</li>
            <li>A payment taken with an invoice stays with that invoice. A later payment goes on the customer&apos;s account and pays their oldest unpaid invoices first, the same way the app marks invoices paid.</li>
            <li>Advance or adjusted is money received before the invoice&apos;s date, or an amount cleared through another account or a journal entry.</li>
            <li>Returned is the part of an invoice cleared by a sales return. A return goes to the customer&apos;s oldest unpaid invoice, which may not be the sale the goods came from.</li>
            <li>A customer&apos;s cheque counts once it clears. Until then the amount shows as unpaid.</li>
            <li>With Up to today, an earlier period&apos;s figures change as customers pay.</li>
            <li>This is not money received in the period. For that, use Receipts &amp; Payments by Mode.</li>
          </ul>
        </details>
      </div>
      <style>{`@media print { body * { visibility: hidden; } #sales-by-mode, #sales-by-mode * { visibility: visible; } #sales-by-mode { position: absolute; left: 0; top: 0; width: 100%; } }`}</style>
    </div>
  );
}
