import { validateADDate } from "@/lib/calendar";
import { pageSizeOf } from "@/lib/paging";

// What a paged list is showing, as kept in the page's address, so it survives a save, a reload and the Back button. Pure, so it
// can be used on both sides and unit-tested.

/** What sets one list apart: the name of its "who or what" filter in the address, and the orders and states it knows. */
export type ListSpec<S extends string = string, T extends string = string> = { pick: string; sorts: readonly S[]; states: readonly T[] };

export type ListQuery<S extends string = string, T extends string = string> = {
  /** The first day of the month picked in the strip, or "" for the whole year. */
  month: string;
  search: string;
  from: string;
  to: string;
  /** The id picked in the filter: a customer, a supplier or a category. */
  pickId: string;
  state: T | "";
  /** Null is the usual order: newest first. */
  sort: S | null;
  dir: "asc" | "desc";
  page: number;
  size: number;
};
export type QueryOf<Spec> = Spec extends ListSpec<infer S, infer T> ? ListQuery<S, T> : never;

const listSpec = <const S extends string, const T extends string>(spec: ListSpec<S, T>) => spec;
export const INVOICE_LIST = listSpec({ pick: "customer", sorts: ["date", "number", "party", "total", "mode"], states: ["unpaid", "partially_paid", "paid", "overdue", "void"] });
/** "pending": recorded by amount, with the items still to be added. */
export const BILL_LIST = listSpec({ pick: "supplier", sorts: ["date", "number", "party", "total", "mode"], states: ["unpaid", "partially_paid", "paid", "overdue", "void", "pending"] });
export const EXPENSE_LIST = listSpec({ pick: "category", sorts: ["date", "number", "category", "net", "total"], states: ["unpaid", "partially_paid", "paid", "void"] });

export type ListParams = Record<string, string | string[] | undefined>;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Reads the address; anything that makes no sense is left out rather than failing. */
export function parseListQuery<S extends string, T extends string>(spec: ListSpec<S, T>, params: ListParams, savedSize?: string): ListQuery<S, T> {
  const one = (k: string) => {
    const v = params[k];
    return (Array.isArray(v) ? v[0] : v) ?? "";
  };
  const date = (k: string) => (validateADDate(one(k)) ? one(k) : "");
  const page = Number(one("page"));
  return {
    month: date("month"),
    search: one("q").trim().slice(0, 100),
    from: date("from"),
    to: date("to"),
    pickId: UUID.test(one(spec.pick)) ? one(spec.pick) : "",
    state: spec.states.find((x) => x === one("status")) ?? "",
    sort: spec.sorts.find((x) => x === one("sort")) ?? null,
    dir: one("dir") === "desc" ? "desc" : "asc",
    page: Number.isSafeInteger(page) && page > 0 && page < 1_000_000 ? page : 1,
    size: pageSizeOf(one("size"), savedSize),
  };
}

export function listParams(spec: ListSpec, q: ListQuery): URLSearchParams {
  const p = new URLSearchParams();
  const put = (k: string, v: string) => v && p.set(k, v);
  put("month", q.month);
  put("q", q.search);
  put("from", q.from);
  put("to", q.to);
  put(spec.pick, q.pickId);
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
export function changeListQuery<Q extends ListQuery>(q: Q, change: Partial<Q>): Q {
  const next = { ...q, page: 1, ...change };
  if (change.month) next.from = next.to = "";
  if (change.from || change.to || (change.search && !q.search)) next.month = "";
  return next;
}
