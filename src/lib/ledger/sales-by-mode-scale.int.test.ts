import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, tenants } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";
import { todayIso } from "@/lib/calendar";
import { salesByMode } from "./sales-by-mode";
import { addUp } from "./sales-by-mode-rules";

// How "Sales by payment mode" (the report and the dashboard panel) holds up on a large organization. Opt-in: PERF_SCALE=1 for 30,000 invoices (a year),
// or PERF_SCALE=<number of invoices>. It builds them in a throwaway organization and removes them.
// Half the sales are paid when entered; the rest of the paid ones are paid later on the customer's account, which is what has to be matched. One customer
// stands for "Cash Sale" and holds a fifth of all invoices.
const SCALE = Number(process.env.PERF_SCALE ?? 0);
const N = SCALE > 1 ? SCALE : 30_000;
const out = (text: string) => void process.stdout.write(`${text}\n`);

let org: Awaited<ReturnType<typeof createTempOrg>>;
const today = todayIso();
const run = (q: ReturnType<typeof sql>) => db.execute(q);
const dropScratch = async () => {
  for (const name of ["sbm_c", "sbm_i"]) await db.execute(sql.raw(`drop table if exists ${name}`));
};

async function build() {
  await dropScratch();
  const t = org.tenantId;
  const u = org.userId;
  const byCode = async (code: string) => (await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.tenantId, t), eq(accounts.code, code))))[0].id;
  const [cash, revenue, ar] = await Promise.all(["1000", "4000", "1100"].map(byCode));

  await run(sql`create table sbm_c as select g rn, gen_random_uuid() id, gen_random_uuid() ar from generate_series(1, 300) g`);
  await run(sql`insert into accounts (id, tenant_id, code, name, category, parent_account_id) select ar, ${t}::uuid, '1100.P' || rn, 'Perf customer ' || rn, 'asset', ${ar}::uuid from sbm_c`);
  await run(sql`insert into customers (id, tenant_id, name, receivable_account_id) select id, ${t}::uuid, 'Perf customer ' || rn, ar from sbm_c`);
  // kind 0: paid when entered. kind 1: paid later on the customer's account. kind 2: still owed.
  await run(sql`create table sbm_i as
    select g i, gen_random_uuid() id, gen_random_uuid() receipt_entry, gen_random_uuid() pay_id,
           (current_date - 5 - (random() * 350)::int) dt, round((500 + random() * 49500)::numeric, 2) total,
           case when g % 10 < 5 then 0 when g % 10 < 8 then 1 else 2 end kind,
           case when g % 5 = 0 then 1 else 2 + (g % 299) end customer
    from generate_series(1, ${N}::int) g`);
  await run(sql`insert into sales_invoices (id, tenant_id, customer_id, invoice_number, invoice_date, gross_amount, subtotal, tax_amount, total, status, amount_paid)
    select i.id, ${t}::uuid, c.id, 'S-' || i.i, i.dt, i.total, i.total, 0, i.total, (case when i.kind = 2 then 'sent' else 'paid' end)::invoice_status, case when i.kind = 2 then 0 else i.total end
    from sbm_i i join sbm_c c on c.rn = i.customer`);
  await run(sql`insert into journal_entries (id, tenant_id, entry_date, source_type, source_id, created_by) select id, ${t}::uuid, dt, 'sale', id, ${u}::uuid from sbm_i`);
  await run(sql`insert into journal_lines (journal_entry_id, account_id, debit_amount, credit_amount) select i.id, c.ar, i.total, 0 from sbm_i i join sbm_c c on c.rn = i.customer`);
  await run(sql`insert into journal_lines (journal_entry_id, account_id, debit_amount, credit_amount) select id, ${revenue}::uuid, 0, total from sbm_i`);

  // Receipt entries: taken with the invoice (source = the invoice) or a later payment (no source, found through the payment).
  await run(sql`insert into journal_entries (id, tenant_id, entry_date, source_type, source_id, created_by)
    select receipt_entry, ${t}::uuid, case when kind = 0 then dt else dt + 3 end, 'receipt', case when kind = 0 then id else null end, ${u}::uuid from sbm_i where kind < 2`);
  await run(sql`insert into journal_lines (journal_entry_id, account_id, debit_amount, credit_amount, payment_mode_name) select receipt_entry, ${cash}::uuid, total, 0, case when i % 3 = 0 then 'Fonepay' else 'Cash' end from sbm_i where kind < 2`);
  await run(sql`insert into journal_lines (journal_entry_id, account_id, debit_amount, credit_amount) select i.receipt_entry, c.ar, 0, i.total from sbm_i i join sbm_c c on c.rn = i.customer where i.kind < 2`);
  await run(sql`insert into payments_ledger (id, tenant_id, payment_number, direction, payment_type, payment_date, party_type, customer_id, account_id, payment_mode_name, amount, status, origin, journal_entry_id, created_by)
    select i.pay_id, ${t}::uuid, 'SP-' || i.i, 'money_in', 'customer_payment', case when i.kind = 0 then i.dt else i.dt + 3 end, 'customer', c.id, ${cash}::uuid, case when i.i % 3 = 0 then 'Fonepay' else 'Cash' end, i.total, 'posted',
           (case when i.kind = 0 then 'embedded' else 'standalone' end)::payment_origin, i.receipt_entry, ${u}::uuid
    from sbm_i i join sbm_c c on c.rn = i.customer where i.kind < 2`);
  await run(sql`insert into payment_allocations (payment_id, target_type, target_id, allocated_amount) select pay_id, 'sales_invoice', id, total from sbm_i where kind = 0`);
  await run(sql`analyze`);
}

describe.skipIf(!SCALE)("sales by payment mode on a large organization", () => {
  beforeAll(async () => {
    org = await createTempOrg("ZZ Scale Modes");
    const start = performance.now();
    await build();
    out(`built ${N} invoices in ${Math.round((performance.now() - start) / 1000)}s`);
  }, 900_000);

  afterAll(async () => {
    await dropScratch();
    const t = org.tenantId;
    await run(sql`delete from payments_ledger where tenant_id = ${t}::uuid`);
    await run(sql`delete from journal_lines where journal_entry_id in (select id from journal_entries where tenant_id = ${t}::uuid)`);
    await run(sql`delete from journal_entries where tenant_id = ${t}::uuid`);
    await db.delete(tenants).where(eq(tenants.id, t));
  }, 900_000);

  it("works out a month and a year, and adds up", async () => {
    const back = (days: number) => new Date(Date.parse(today + "T00:00:00Z") - days * 86_400_000).toISOString().slice(0, 10);
    for (const [name, days] of [["one month", 30], ["one year", 365]] as const) {
      const start = performance.now();
      const r = await salesByMode(org.tenantId, back(days), today);
      const loaded = performance.now();
      const total = addUp(r.invoices, "today");
      out(`${name}: ${r.invoices.length} invoices, ${Math.round(loaded - start)} ms to load and match, ${Math.round(performance.now() - loaded)} ms to add up, ${Math.round(JSON.stringify(r).length / 1024)} KB sent to the report screen`);
      expect(total.unknown).toBe(0);
      const parts = Object.values(total.modes).reduce((s, v) => s + v, 0) + total.adjusted + total.returned + total.unpaid;
      expect(parts).toBeCloseTo(total.invoiced, 1);
    }
  }, 600_000);
});
