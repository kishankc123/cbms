import { and, asc, count, desc, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, paymentAllocations, payments, purchaseBills, vendors } from "@/db/schema";
import type { BILL_LIST, QueryOf } from "@/lib/list-query";
import { amountContains, likeText, listScope, paidStateSql, readPage, yearFigures, type ListFrame, type ListView, type PaidState } from "@/lib/list-scope";
import { paymentModesByBill } from "./bill-payment-modes";

export type BillRow = {
  id: string;
  billNumber: string;
  /** The supplier, else what the bill says it was for. */
  name: string;
  hasSupplier: boolean;
  billDate: string;
  total: number;
  state: PaidState;
  /** Recorded by amount: the items are still to be added. */
  detailsPending: boolean;
  /** Entered with stock items. */
  hasItems: boolean;
  /** How it was paid: the mode of each payment made, then Credit when something is still owed. */
  modes: string[];
};
export type BillList = ListFrame & {
  rows: BillRow[];
  /** For the month picked, else the year. The search and the filters do not change them. */
  summary: { total: number; paid: number; outstanding: number; overdue: number };
};

/** The payment modes of each bill as one piece of text, to sort by. The same payments as paymentModesByBill. */
const modesSubquery = (tenantId: string) => sql`(
  select bill_id, string_agg(distinct label, ', ' order by label) as label from (
    select pa.target_id as bill_id, coalesce(p.payment_mode_name, a.name) as label
    from ${paymentAllocations} pa join ${payments} p on p.id = pa.payment_id join ${accounts} a on a.id = p.account_id
    where p.tenant_id = ${tenantId} and p.status <> 'voided' and pa.target_type = 'purchase_bill'
  ) m group by bill_id
) as paid_by`;

/** One page of the consumable ("cash") or stockable ("credit") purchases, with the totals of all of them. */
export async function listBills(tenantId: string, purchaseType: "cash" | "credit", q: QueryOf<typeof BILL_LIST>, view: ListView): Promise<BillList> {
  const t = purchaseBills;
  const mine = and(eq(t.tenantId, tenantId), eq(t.purchaseType, purchaseType));
  const { month, inYear, inScope, inDates } = listScope(t.billDate, mine, q, view);
  const state = paidStateSql(t.status, t.dueDate, view.today);
  const live = sql`${t.status} <> 'void'`;
  const name = sql<string>`coalesce(${vendors.name}, ${t.description}, '')`;
  const where = and(
    inDates,
    q.pickId ? eq(t.vendorId, q.pickId) : undefined,
    q.state === "pending" ? and(eq(t.detailsPending, true), live) : q.state ? sql`${state} = ${q.state}` : undefined,
    q.search ? or(ilike(t.billNumber, likeText(q.search)), ilike(name, likeText(q.search)), amountContains(t.total, q.search)) : undefined
  );

  const way = q.dir === "desc" ? desc : asc;
  const newestFirst = [desc(t.billDate), desc(t.billNumber), desc(t.id)];
  // What is still owed is on Credit: a bill with nothing paid says Credit, and a part-paid one, for example, "Cash, Credit".
  const mode = sql`case when ${t.status} = 'void' then 'Void' else coalesce(nullif(concat_ws(', ', paid_by.label, case when ${t.status} <> 'paid' then 'Credit' end), ''), 'Paid') end`;
  const order = {
    date: [way(t.billDate), way(t.billNumber), way(t.id)],
    number: [way(t.billNumber), ...newestFirst],
    party: [way(sql`lower(${name})`), ...newestFirst],
    total: [way(t.total), ...newestFirst],
    mode: [way(mode), ...newestFirst],
  };
  const read = (limit: number, offset: number) => {
    const base = db
      .select({
        id: t.id,
        billNumber: t.billNumber,
        name,
        hasSupplier: sql<boolean>`${t.vendorId} is not null`,
        billDate: t.billDate,
        total: t.total,
        status: t.status,
        state,
        detailsPending: t.detailsPending,
        hasItems: sql<boolean>`jsonb_path_exists(${t.lineItems}, '$[*].itemId ? (@ != null && @ != "")')`,
      })
      .from(t)
      .leftJoin(vendors, eq(vendors.id, t.vendorId))
      .$dynamic();
    return (q.sort === "mode" ? base.leftJoin(modesSubquery(tenantId), sql`paid_by.bill_id = ${t.id}`) : base)
      .where(where)
      .orderBy(...(q.sort ? order[q.sort] : newestFirst))
      .limit(limit)
      .offset(offset);
  };

  const owing = sql`case when ${t.status} = 'paid' then 0 else greatest(${t.total} - ${t.amountPaid}, 0) end`;
  const [{ rows, page, matching }, figures, [sums]] = await Promise.all([
    readPage(q, read, db.select({ matching: count() }).from(t).leftJoin(vendors, eq(vendors.id, t.vendorId)).where(where)),
    yearFigures(t, t.billDate, t.total, live, mine, inYear, view),
    db
      .select({
        total: sql<string>`coalesce(sum(${t.total}) filter (where ${live}), 0)`,
        paid: sql<string>`coalesce(sum(case when ${t.status} = 'paid' then ${t.total} else ${t.amountPaid} end) filter (where ${live}), 0)`,
        outstanding: sql<string>`coalesce(sum(${owing}) filter (where ${live}), 0)`,
        overdue: sql<string>`coalesce(sum(${owing}) filter (where ${state} = 'overdue'), 0)`,
      })
      .from(t)
      .where(inScope),
  ]);
  const modes = await paymentModesByBill(tenantId, rows.map((r) => r.id));
  return {
    ...figures,
    rows: rows.map(({ status, ...r }) => ({ ...r, total: Number(r.total), modes: [...(modes[r.id] ?? []), ...(status === "paid" ? [] : ["Credit"])] })),
    page,
    matching,
    month,
    summary: { total: Number(sums.total), paid: Number(sums.paid), outstanding: Number(sums.outstanding), overdue: Number(sums.overdue) },
  };
}
