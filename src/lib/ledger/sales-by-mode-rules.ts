// Sales by payment mode: for the invoices of a period, how much of each was paid by which mode, taken off by an advance or another account, cleared by a
// return, or is still unpaid. Pure, no database, so the screen, the spreadsheet and the tests use the same figures.
//
// The books don't record which invoice a later payment was for: it goes on the customer's ledger, and their invoices are marked paid oldest first
// (party-settlement.ts). The same rule is followed here to say what covered each invoice. How much of an invoice is paid is never worked out again: it is
// the invoice's own saved paid figure, so "unpaid" here matches the invoice list and Receivable Ageing.

import { NO_MODE } from "./daybook-rules";
import { bucketOf, type Grain } from "@/lib/dashboard/cash-flow-rules";
import { addDays, formatDate, type CalendarSystem } from "@/lib/calendar";

export { NO_MODE };
export type { Grain };

/**
 * money: new money through a payment mode. adjusted: an advance held before the invoice, or cleared through another account. returned: taken off by a sales
 * return. unknown: the invoice is marked paid but the books hold nothing that shows how (older records).
 */
export type PartKind = "money" | "adjusted" | "returned" | "unknown";

export type Part = {
  kind: PartKind;
  /** The payment mode for money; otherwise what cleared it, in words. */
  label: string;
  amount: number;
  date: string;
  /** Taken when the invoice was entered (what the Daybook shows against the sale). */
  atSale: boolean;
};

/** Something on a customer's ledger that can clear their invoices: a later payment, a return, an advance, a journal entry. */
export type LedgerCredit = { date: string; order: string; amount: number; kind: PartKind; label: string };
/** Something on their ledger that takes from those instead of from an invoice: an opening balance owed, a journal entry, money paid back to them. */
export type LedgerDebit = { date: string; order: string; amount: number; refund: boolean };

export type SettledInvoice = {
  id: string;
  number: string;
  date: string;
  total: number;
  /** The invoice's saved paid figure. */
  paid: number;
  /** What the payment records say was paid together with it or allocated to it, which stays with it. */
  ownAllocated: number;
  /** What that was made of: the payment lines entered with the invoice (even an older one with no payment record), or payments an earlier version allocated to it. */
  own: Part[];
};

export const OTHER_CREDIT = "No payment found on the customer's account";
export const UNMATCHED = "No payment line saved";

const cents = (n: number) => Math.round(n * 100);

/** For all of one customer's live invoices: the parts that make up each one's paid figure. */
export function attributeCustomer(invoices: SettledInvoice[], credits: LedgerCredit[], debits: LedgerDebit[]): Map<string, Part[]> {
  const byWhen = <T extends { date: string; order: string }>(a: T, b: T) => a.date.localeCompare(b.date) || a.order.localeCompare(b.order);
  const ordered = [...invoices].sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number) || a.id.localeCompare(b.id));

  // First, what stays with each invoice. A payment line that the invoice's paid figure doesn't need (the app moved that money to an older invoice) can clear others.
  const spare: LedgerCredit[] = [];
  const kept = new Map<string, { parts: Part[]; total: number }>();
  for (const inv of ordered) {
    const paid = Math.max(Math.min(cents(inv.paid), cents(inv.total)), 0);
    const lines = inv.own.reduce((s, p) => s + cents(p.amount), 0);
    const total = Math.min(Math.max(cents(inv.ownAllocated), lines), paid);
    const parts: Part[] = [];
    let left = total;
    for (const p of inv.own) {
      const take = Math.max(Math.min(cents(p.amount), left), 0);
      if (take > 0) parts.push({ ...p, amount: take / 100 });
      left -= take;
      if (cents(p.amount) > take) spare.push({ date: p.date, order: inv.number, amount: (cents(p.amount) - take) / 100, kind: p.kind, label: p.label });
    }
    if (left > 0) parts.push({ kind: "unknown", label: UNMATCHED, amount: left / 100, date: inv.date, atSale: false });
    kept.set(inv.id, { parts, total });
  }

  const sources = [...credits, ...spare].sort(byWhen).map((c) => ({ ...c, left: cents(c.amount) }));

  const consume = (from: typeof sources, want: number) => {
    let left = want;
    for (const s of from) {
      if (left <= 0) break;
      const take = Math.min(s.left, left);
      s.left -= take;
      left -= take;
    }
    return left;
  };
  // What the customer owes apart from invoices is paid out of the earliest credits first.
  for (const d of debits.filter((x) => !x.refund).sort(byWhen)) consume(sources, cents(d.amount));
  // Money paid back to them undoes what was there to give back: a return first, then the latest other credit before it.
  for (const d of debits.filter((x) => x.refund).sort(byWhen)) {
    const before = sources.filter((s) => s.date <= d.date).reverse();
    const left = consume([...before.filter((s) => s.kind === "returned"), ...before.filter((s) => s.kind !== "returned")], cents(d.amount));
    consume(sources, left);
  }

  const out = new Map<string, Part[]>();
  let first = 0; // sources before this one are used up
  for (const inv of ordered) {
    const paid = Math.max(Math.min(cents(inv.paid), cents(inv.total)), 0);
    const { parts, total: ownTotal } = kept.get(inv.id)!;

    let need = paid - ownTotal;
    while (first < sources.length && sources[first].left <= 0) first++;
    for (let at = first; at < sources.length; at++) {
      const s = sources[at];
      if (need <= 0) break;
      const take = Math.min(s.left, need);
      if (take <= 0) continue;
      s.left -= take;
      need -= take;
      // Money received before the invoice's date was an advance by the time the invoice was raised.
      const advance = s.kind === "money" && s.date < inv.date;
      parts.push({ kind: advance ? "adjusted" : s.kind, label: advance ? `Advance (${s.label})` : s.label, amount: take / 100, date: s.date, atSale: false });
    }
    if (need > 0) parts.push({ kind: "unknown", label: OTHER_CREDIT, amount: need / 100, date: inv.date, atSale: false });
    out.set(inv.id, parts);
  }
  return out;
}

// ------------------------------------------------------------------ the report

/** today: every payment counted so far. sale: only what was taken when the invoice was entered; the rest shows as unpaid, as in the Daybook. */
export type Basis = "today" | "sale";

export type ReportInvoice = { id: string; number: string; date: string; customerId: string; customer: string; total: number; parts: Part[] };

export type Figures = { invoiced: number; count: number; modes: Record<string, number>; adjusted: number; returned: number; unknown: number; unpaid: number };

export const partsFor = (inv: ReportInvoice, basis: Basis) => (basis === "sale" ? inv.parts.filter((p) => p.atSale) : inv.parts);

export function unpaidOf(inv: ReportInvoice, basis: Basis): number {
  return (cents(inv.total) - partsFor(inv, basis).reduce((s, p) => s + cents(p.amount), 0)) / 100;
}

export function addUp(invoices: ReportInvoice[], basis: Basis): Figures {
  const modes = new Map<string, number>();
  let invoiced = 0;
  let adjusted = 0;
  let returned = 0;
  let unknown = 0;
  let unpaid = 0;
  for (const inv of invoices) {
    invoiced += cents(inv.total);
    unpaid += cents(unpaidOf(inv, basis));
    for (const p of partsFor(inv, basis)) {
      if (p.kind === "money") modes.set(p.label, (modes.get(p.label) ?? 0) + cents(p.amount));
      else if (p.kind === "adjusted") adjusted += cents(p.amount);
      else if (p.kind === "returned") returned += cents(p.amount);
      else unknown += cents(p.amount);
    }
  }
  return { invoiced: invoiced / 100, count: invoices.length, modes: Object.fromEntries([...modes].map(([k, v]) => [k, v / 100])), adjusted: adjusted / 100, returned: returned / 100, unknown: unknown / 100, unpaid: unpaid / 100 };
}

/** The mode columns of a report: the biggest first, "No mode recorded" last. */
export function modeColumns(total: Figures): string[] {
  return Object.keys(total.modes).sort((a, b) => (a === NO_MODE ? 1 : 0) - (b === NO_MODE ? 1 : 0) || total.modes[b] - total.modes[a] || a.localeCompare(b));
}

export type PeriodRow = { key: string; label: string; invoices: ReportInvoice[] };

/** The invoices by day, week (Sunday to Saturday) or month of the organization's calendar; periods with no sales are left out. Labels never reach outside the chosen dates. */
export function groupByPeriod(invoices: ReportInvoice[], grain: Grain, calendar: CalendarSystem, range: { from: string; to: string }): PeriodRow[] {
  const groups = new Map<string, { start: string; invoices: ReportInvoice[] }>();
  for (const inv of invoices) {
    const b = bucketOf(inv.date, grain, calendar);
    const g = groups.get(b.key) ?? { start: b.start, invoices: [] };
    g.invoices.push(inv);
    groups.set(b.key, g);
  }
  const label = (start: string, key: string) => {
    if (grain === "day") return formatDate(key, calendar, "long");
    if (grain === "month") return bucketOf(start, "month", calendar).label;
    const first = start < range.from ? range.from : start;
    const end = addDays(start, 6);
    const last = end > range.to ? range.to : end;
    return first === last ? formatDate(first, calendar, "long") : `${formatDate(first, calendar, "short")} – ${formatDate(last, calendar, "long")}`;
  };
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, g]) => ({ key, label: label(g.start, key), invoices: g.invoices }));
}

export const OTHER_MODES = "Other modes";
const PANEL_MODES = 5;

export type PanelRow = { label: string; kind: "money" | "adjusted" | "returned" | "unknown" | "unpaid"; amount: number };

/** The dashboard panel's rows, from the same figures as the report: the five biggest modes with the rest as one, then what wasn't new money. Unpaid always shows. */
export function panelRows(total: Figures): PanelRow[] {
  const columns = modeColumns(total);
  const biggest = new Set([...columns].sort((a, b) => total.modes[b] - total.modes[a]).slice(0, PANEL_MODES));
  const rest = columns.filter((m) => !biggest.has(m)).reduce((s, m) => s + cents(total.modes[m]), 0) / 100;
  const rows: PanelRow[] = columns.filter((m) => biggest.has(m)).map((m) => ({ label: m, kind: "money", amount: total.modes[m] }));
  if (rest > 0) rows.push({ label: OTHER_MODES, kind: "money", amount: rest });
  const also: PanelRow[] = [
    { label: "Advance or adjusted", kind: "adjusted", amount: total.adjusted },
    { label: "Returned", kind: "returned", amount: total.returned },
    { label: "How paid not recorded", kind: "unknown", amount: total.unknown },
  ];
  return [...rows, ...also.filter((r) => r.amount > 0.004), { label: "Unpaid", kind: "unpaid", amount: total.unpaid }];
}

/** Which figure of the table was picked, to list the invoices behind it. */
export type Column = { type: "mode"; label: string } | { type: "invoiced" | "adjusted" | "returned" | "unknown" | "unpaid" };

export function amountIn(inv: ReportInvoice, column: Column, basis: Basis): number {
  if (column.type === "invoiced") return inv.total;
  if (column.type === "unpaid") return unpaidOf(inv, basis);
  return partsFor(inv, basis).filter((p) => (column.type === "mode" ? p.kind === "money" && p.label === column.label : p.kind === column.type)).reduce((s, p) => s + cents(p.amount), 0) / 100;
}
