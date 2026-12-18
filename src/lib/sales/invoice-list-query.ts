import { validateADDate } from "@/lib/calendar";
import { pageSizeOf } from "@/lib/paging";

// What the invoice list is showing, as kept in the page's address, so it survives a save, a reload and the Back button.

export const INVOICE_SORTS = ["date", "invoiceNumber", "customer", "total", "mode"] as const;
export type InvoiceSort = (typeof INVOICE_SORTS)[number];
export const INVOICE_STATES = ["unpaid", "partially_paid", "paid", "overdue", "void"] as const;
export type InvoiceState = (typeof INVOICE_STATES)[number];

export type InvoiceListQuery = {
  /** The first day of the month picked in the strip, or "" for the whole year. */
  month: string;
  search: string;
  from: string;
  to: string;
  customerId: string;
  state: InvoiceState | "";
  /** Null is the usual order: newest first. */
  sort: InvoiceSort | null;
  dir: "asc" | "desc";
  page: number;
  size: number;
};

type Params = Record<string, string | string[] | undefined>;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Reads the address; anything that makes no sense is left out rather than failing. */
export function parseInvoiceListQuery(params: Params, savedSize?: string): InvoiceListQuery {
  const one = (k: string) => {
    const v = params[k];
    return (Array.isArray(v) ? v[0] : v) ?? "";
  };
  const date = (k: string) => (validateADDate(one(k)) ? one(k) : "");
  const pick = <T extends string>(k: string, from: readonly T[]) => from.find((x) => x === one(k));
  const page = Number(one("page"));
  return {
    month: date("month"),
    search: one("q").trim().slice(0, 100),
    from: date("from"),
    to: date("to"),
    customerId: UUID.test(one("customer")) ? one("customer") : "",
    state: pick("status", INVOICE_STATES) ?? "",
    sort: pick("sort", INVOICE_SORTS) ?? null,
    dir: one("dir") === "desc" ? "desc" : "asc",
    page: Number.isSafeInteger(page) && page > 0 && page < 1_000_000 ? page : 1,
    size: pageSizeOf(one("size"), savedSize),
  };
}

export function invoiceListParams(q: InvoiceListQuery): URLSearchParams {
  const p = new URLSearchParams();
  const put = (k: string, v: string) => v && p.set(k, v);
  put("month", q.month);
  put("q", q.search);
  put("from", q.from);
  put("to", q.to);
  put("customer", q.customerId);
  put("status", q.state);
  if (q.sort) {
    p.set("sort", q.sort);
    p.set("dir", q.dir);
  }
  if (q.page > 1) p.set("page", String(q.page));
  p.set("size", String(q.size));
  return p;
}

/**
 * The query after a change. Any change but the page itself goes back to page 1. A month and a pair of typed dates are two ways
 * of saying the same thing, so one clears the other. Starting a search looks through the whole year, whichever month was picked;
 * a month picked after that narrows the search to it.
 */
export function changeInvoiceQuery(q: InvoiceListQuery, change: Partial<InvoiceListQuery>): InvoiceListQuery {
  const next = { ...q, page: 1, ...change };
  if (change.month) next.from = next.to = "";
  if (change.from || change.to || (change.search && !q.search)) next.month = "";
  return next;
}
