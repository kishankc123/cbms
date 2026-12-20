"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ShoppingCart } from "lucide-react";
import { getBillDetail, voidBill } from "./actions";
import { DocumentDetailDialog } from "@/components/document-detail-dialog";
import type { DocumentDetailView } from "@/lib/ledger/document-detail";
import { NewPaymentModal } from "../payments/new-payment-modal";
import { getPaymentFormOptions } from "../payments/actions";
import { getReconciledWarningAction } from "../suppliers/reconcile/status-actions";
import { RowMenu } from "@/components/row-menu";
import { useProblem } from "@/components/problem-dialog";
import { D } from "@/components/calendar/date-text";
import { DatePicker } from "@/components/calendar/date-picker";
import { todayIso } from "@/lib/calendar";
import { Button } from "@/components/ui/button";
import { controlClass, Select } from "@/components/ui/field";
import { Amount, RowActions, SortableTh, Td, Th, Tr } from "@/components/ui/data-table";
import { FilterBar, SearchInput } from "@/components/ui/filters";
import { StatStrip } from "@/components/ui/stat-strip";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { PagedList } from "@/components/ui/paged-list";
import { useListQuery } from "@/components/ui/use-list-query";
import { EmptyState } from "@/components/ui/empty-state";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { BILL_LIST, type QueryOf } from "@/lib/list-query";
import type { PaidState } from "@/lib/list-scope";
import type { BillList, BillRow } from "@/lib/purchases/bill-list";

type Vendor = { id: string; name: string };
type Query = QueryOf<typeof BILL_LIST>;
/** One page of the bills. What is shown (month, search, filters, order, page) is kept in the address and read by the server. */
export type BillsView = { list: BillList; query: Query; vendors: Vendor[]; /** Every fiscal year is being shown. */ allYears: boolean };

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "unpaid", label: "Unpaid" },
  { value: "partially_paid", label: "Partially paid" },
  { value: "paid", label: "Paid" },
  { value: "overdue", label: "Overdue" },
  { value: "void", label: "Void" },
];

const BADGE: Record<PaidState, { tone: StatusTone; label: string }> = {
  void: { tone: "neutral", label: "Void" },
  paid: { tone: "success", label: "Paid" },
  overdue: { tone: "critical", label: "Overdue" },
  partially_paid: { tone: "pending", label: "Partially paid" },
  unpaid: { tone: "action", label: "Unpaid" },
};

const fmt = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2 });

export function BillsTable({
  list,
  query,
  vendors,
  allYears,
  onEdit,
  onRecord,
  markStock = false,
  offerPending = false,
}: BillsView & {
  onEdit?: (billId: string) => void;
  /** With Track COGS off: records a bill that waited for item details as an ordinary purchase, in place of adding its items. */
  onRecord?: (billId: string) => void;
  /** With Track COGS off, marks the bills that were entered with stock items: they are still edited that way. */
  markStock?: boolean;
  /** Some bills still wait for their items: offers them in the status filter. */
  offerPending?: boolean;
}) {
  const { q, show, navigating, search, typeSearch, filtering, clearFilters, toggleSort, dirOf } = useListQuery(BILL_LIST, query);
  const router = useRouter();
  const ask = useConfirm();
  const { report, dialog } = useProblem();
  const pendingLabel = onRecord ? "Not in purchases" : "Details pending";

  // The details pop-up of a row (double-tap, double-click or swipe), and the payment form opened from it.
  const [detail, setDetail] = useState<DocumentDetailView | null>(null);
  const [payForm, setPayForm] = useState<{ options: Awaited<ReturnType<typeof getPaymentFormOptions>>; bill: DocumentDetailView } | null>(null);

  async function openDetail(id: string) {
    try {
      setDetail(await getBillDetail(id));
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not open the bill", null);
    }
  }

  async function recordPayment(d: DocumentDetailView) {
    try {
      const options = await getPaymentFormOptions();
      setDetail(null);
      setPayForm({ options, bill: d });
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not open the payment form", null);
    }
  }

  async function voidRow(b: Pick<BillRow, "id" | "billNumber">) {
    const warning = await getReconciledWarningAction({ kind: "bill", id: b.id }).catch(() => null);
    if (!(await ask(`Void bill ${b.billNumber}?${warning ? `\n\n${warning}` : ""}`, { danger: true, confirmLabel: "Void" }))) return;
    const fd = new FormData();
    fd.set("billId", b.id);
    try {
      await voidBill(fd);
      router.refresh();
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not void the bill", null);
    }
  }

  const { summary } = list;

  return (
    <div className="space-y-4">
      <StatStrip
        items={[
          { label: "Total purchases", value: fmt(summary.total) },
          { label: "Paid", value: fmt(summary.paid) },
          { label: "Outstanding", value: fmt(summary.outstanding), tone: summary.outstanding > 0.005 ? "warning" : "default" },
          { label: "Overdue", value: fmt(summary.overdue), tone: summary.overdue > 0.005 ? "danger" : "default" },
        ]}
      />

      <FilterBar>
        <SearchInput value={search} onChange={typeSearch} placeholder="Search supplier, bill # or amount" />
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-2">From</span>
          <DatePicker value={q.from} onChange={(from) => show({ from })} className={`${controlClass} w-40`} />
          <span className="text-xs text-ink-2">To</span>
          <DatePicker value={q.to} onChange={(to) => show({ to })} className={`${controlClass} w-40`} />
        </div>
        <Select aria-label="Supplier" value={q.pickId} onChange={(e) => show({ pickId: e.target.value })} className="w-44">
          <option value="">All suppliers</option>
          {vendors.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </Select>
        <Select aria-label="Status" value={q.state} onChange={(e) => show({ state: e.target.value as Query["state"] })} className="w-36">
          {STATUS_OPTIONS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
          {(offerPending || q.state === "pending") && <option value="pending">{pendingLabel}</option>}
        </Select>
        {filtering && (
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            Clear filters
          </Button>
        )}
      </FilterBar>

      <PagedList
        list={list}
        size={query.size}
        month={q.month}
        allYears={allYears}
        navigating={navigating}
        one="bill"
        many="bills"
        onChange={show}
        empty={
          list.year.count === 0 ? (
            <EmptyState icon={ShoppingCart} title="No bills yet" description="Record a purchase from the Add tab and its bill will be listed here." />
          ) : (
            <EmptyState icon={ShoppingCart} title="No bills match" description="Try a different search, or clear the filters." action={<Button onClick={clearFilters}>Clear filters</Button>} />
          )
        }
      >
        <thead>
          <Tr className="hover:bg-transparent">
            <SortableTh direction={dirOf("date")} onSort={() => toggleSort("date")}>
              Date
            </SortableTh>
            <SortableTh direction={dirOf("number")} onSort={() => toggleSort("number")}>
              Bill #
            </SortableTh>
            <SortableTh direction={dirOf("party")} onSort={() => toggleSort("party")}>
              Supplier / details
            </SortableTh>
            <SortableTh align="right" direction={dirOf("total")} onSort={() => toggleSort("total")}>
              Total
            </SortableTh>
            <SortableTh direction={dirOf("mode")} onSort={() => toggleSort("mode")}>
              Mode of payment
            </SortableTh>
            <Th>Status</Th>
            <Th className="w-10" />
          </Tr>
        </thead>
        <tbody>
          {list.rows.map((b) => {
            const badge = BADGE[b.state];
            const voided = b.state === "void";
            return (
              <Tr key={b.id}>
                <Td className="whitespace-nowrap">
                  <D value={b.billDate} />
                </Td>
                <Td className="whitespace-nowrap font-mono text-xs">
                  {b.billNumber}
                  {markStock && !voided && b.hasItems && (
                    <span className="ml-2 align-middle">
                      <StatusPill tone="neutral">Stock</StatusPill>
                    </span>
                  )}
                  {b.detailsPending && !voided && (
                    <span className="ml-2 align-middle">
                      <StatusPill tone="pending">{pendingLabel}</StatusPill>
                    </span>
                  )}
                </Td>
                <Td className="max-w-56 truncate">{b.name || "—"}</Td>
                <Td numeric className="font-medium">
                  <Amount value={b.total} />
                </Td>
                <Td className="text-ink-2">{voided ? "—" : b.modes.join(", ") || "Paid"}</Td>
                <Td>
                  <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                </Td>
                <Td className="whitespace-nowrap">
                  <RowActions>
                    <RowMenu
                      onOpen={() => void openDetail(b.id)}
                      items={[
                        b.detailsPending && onRecord
                          ? { label: "Record as purchase", onClick: () => onRecord(b.id), hidden: voided }
                          : { label: b.detailsPending ? "Add item details" : "Edit", onClick: () => onEdit?.(b.id), hidden: voided || !onEdit },
                        { label: "Void", onClick: () => voidRow(b), danger: true, hidden: voided },
                      ]}
                    />
                  </RowActions>
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </PagedList>

      {detail && (() => {
        const row = list.rows.find((x) => x.id === detail.id);
        const voided = detail.status === "void";
        return (
          <DocumentDetailDialog
            detail={detail}
            pendingLabel={onRecord ? pendingLabel : undefined}
            badge={row ? BADGE[row.state] : BADGE.unpaid}
            onClose={() => setDetail(null)}
            actions={[
              { label: "Record payment", primary: true, onClick: () => void recordPayment(detail), hidden: !detail.canPay || voided || detail.balance <= 0.005 || !detail.partyId || !row?.hasSupplier },
              detail.detailsPending && onRecord
                ? { label: "Record as purchase", onClick: () => { setDetail(null); onRecord(detail.id); }, hidden: voided || !detail.canEdit }
                : { label: detail.detailsPending ? "Add item details" : "Edit", onClick: () => { setDetail(null); onEdit?.(detail.id); }, hidden: voided || !detail.canEdit || !onEdit },
              { label: "Void", danger: true, onClick: () => { setDetail(null); if (row) void voidRow(row); }, hidden: voided || !detail.canVoid || !row },
            ]}
          />
        );
      })()}
      {payForm && (
        <NewPaymentModal
          formOptions={payForm.options}
          fixedDirection="money_out"
          prefill={{ amount: payForm.bill.balance, date: todayIso(), accountId: "", vendorId: payForm.bill.partyId ?? undefined, referenceNumber: payForm.bill.number, description: `Payment for bill ${payForm.bill.number}` }}
          onDone={() => {
            setPayForm(null);
            router.refresh();
          }}
          onCancel={() => setPayForm(null)}
        />
      )}
      {dialog}
    </div>
  );
}
