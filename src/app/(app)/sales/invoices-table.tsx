"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Receipt } from "lucide-react";
import { getInvoiceDetail, voidInvoice } from "./actions";
import { DocumentDetailDialog } from "@/components/document-detail-dialog";
import type { DocumentDetailView } from "@/lib/ledger/document-detail";
import { NewPaymentModal } from "../payments/new-payment-modal";
import { getPaymentFormOptions } from "../payments/actions";
import { EditSingleInvoiceModal } from "./edit-single-invoice-modal";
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
import { INVOICE_LIST, type QueryOf } from "@/lib/list-query";
import type { PaidState } from "@/lib/list-scope";
import type { InvoiceList, InvoiceRow } from "@/lib/sales/invoice-list";

type Customer = { id: string; name: string };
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

/** One page of the invoices. What is shown (month, search, filters, order, page) is kept in the address and read by the server. */
export function InvoicesTable({ list, query, customers, allYears }: { list: InvoiceList; query: QueryOf<typeof INVOICE_LIST>; customers: Customer[]; /** Every fiscal year is being shown. */ allYears: boolean }) {
  const { q, show, navigating, search, typeSearch, filtering, clearFilters, toggleSort, dirOf } = useListQuery(INVOICE_LIST, query);
  const [editingId, setEditingId] = useState<string | null>(null);
  // The details pop-up of a row (double-tap, double-click or swipe), and the payment form opened from it.
  const [detail, setDetail] = useState<DocumentDetailView | null>(null);
  const [payForm, setPayForm] = useState<{ options: Awaited<ReturnType<typeof getPaymentFormOptions>>; invoice: DocumentDetailView } | null>(null);
  const router = useRouter();
  const ask = useConfirm();
  const { report, dialog } = useProblem();

  async function voidRow(invoice: Pick<InvoiceRow, "id" | "invoiceNumber">) {
    if (!(await ask(`Void invoice ${invoice.invoiceNumber}?`, { danger: true, confirmLabel: "Void" }))) return;
    const fd = new FormData();
    fd.set("invoiceId", invoice.id);
    try {
      await voidInvoice(fd);
      router.refresh();
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not void the invoice", null);
    }
  }

  async function openDetail(id: string) {
    try {
      setDetail(await getInvoiceDetail(id));
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not open the invoice", null);
    }
  }

  async function recordPayment(d: DocumentDetailView) {
    try {
      const options = await getPaymentFormOptions();
      setDetail(null);
      setPayForm({ options, invoice: d });
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not open the payment form", null);
    }
  }

  const { summary } = list;

  return (
    <div className="space-y-4">
      <StatStrip
        items={[
          { label: "Total sales", value: fmt(summary.total) },
          { label: "Received", value: fmt(summary.received) },
          { label: "Outstanding", value: fmt(summary.outstanding), tone: summary.outstanding > 0.005 ? "warning" : "default" },
          { label: "Overdue", value: fmt(summary.overdue), tone: summary.overdue > 0.005 ? "danger" : "default" },
        ]}
      />

      <FilterBar>
        <SearchInput value={search} onChange={typeSearch} placeholder="Search customer, invoice # or amount" />
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-2">From</span>
          <DatePicker value={q.from} onChange={(from) => show({ from })} className={`${controlClass} w-40`} />
          <span className="text-xs text-ink-2">To</span>
          <DatePicker value={q.to} onChange={(to) => show({ to })} className={`${controlClass} w-40`} />
        </div>
        <Select aria-label="Customer" value={q.pickId} onChange={(e) => show({ pickId: e.target.value })} className="w-44">
          <option value="">All customers</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select aria-label="Status" value={q.state} onChange={(e) => show({ state: e.target.value as PaidState | "" })} className="w-36">
          {STATUS_OPTIONS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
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
        one="invoice"
        many="invoices"
        onChange={show}
        empty={
          list.year.count === 0 ? (
            <EmptyState icon={Receipt} title="No invoices yet" description="Record a sale from the Add new tab and its invoice will be listed here." />
          ) : (
            <EmptyState icon={Receipt} title="No invoices match" description="Try a different search, or clear the filters." action={<Button onClick={clearFilters}>Clear filters</Button>} />
          )
        }
      >
        <thead>
          <Tr className="hover:bg-transparent">
            <SortableTh direction={dirOf("date")} onSort={() => toggleSort("date")}>
              Date
            </SortableTh>
            <SortableTh direction={dirOf("number")} onSort={() => toggleSort("number")}>
              Invoice #
            </SortableTh>
            <SortableTh direction={dirOf("party")} onSort={() => toggleSort("party")}>
              Customer
            </SortableTh>
            <SortableTh align="right" direction={dirOf("total")} onSort={() => toggleSort("total")}>
              Amount
            </SortableTh>
            <SortableTh direction={dirOf("mode")} onSort={() => toggleSort("mode")}>
              Mode of payment
            </SortableTh>
            <Th>Status</Th>
            <Th className="w-10" />
          </Tr>
        </thead>
        <tbody>
          {list.rows.map((inv) => {
            const badge = BADGE[inv.state];
            return (
              <Tr key={inv.id}>
                <Td className="whitespace-nowrap">
                  <D value={inv.invoiceDate} />
                </Td>
                <Td className="font-mono text-xs">{inv.invoiceNumber}</Td>
                <Td className="max-w-56 truncate">{inv.customerName}</Td>
                <Td numeric className="font-medium">
                  <Amount value={inv.total} />
                </Td>
                <Td className="text-ink-2">{inv.state !== "void" && inv.modes.length ? inv.modes.join(", ") : "—"}</Td>
                <Td>
                  <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                </Td>
                <Td className="whitespace-nowrap">
                  <RowActions>
                    <RowMenu
                      onOpen={() => void openDetail(inv.id)}
                      items={[
                        { label: "Edit", onClick: () => setEditingId(inv.id), hidden: inv.state === "void" },
                        { label: "Void", onClick: () => voidRow(inv), danger: true, hidden: inv.state === "void" },
                      ]}
                    />
                  </RowActions>
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </PagedList>

      {editingId && <EditSingleInvoiceModal invoiceId={editingId} onClose={() => setEditingId(null)} />}
      {detail && (() => {
        const row = list.rows.find((i) => i.id === detail.id);
        const voided = detail.status === "void";
        return (
          <DocumentDetailDialog
            detail={detail}
            badge={row ? BADGE[row.state] : BADGE.unpaid}
            onClose={() => setDetail(null)}
            actions={[
              { label: "Record payment", primary: true, onClick: () => void recordPayment(detail), hidden: !detail.canPay || voided || detail.balance <= 0.005 },
              { label: "Edit", onClick: () => { setDetail(null); setEditingId(detail.id); }, hidden: voided || !detail.canEdit },
              { label: "Void", danger: true, onClick: () => { setDetail(null); if (row) void voidRow(row); }, hidden: voided || !detail.canVoid || !row },
            ]}
          />
        );
      })()}
      {payForm && (
        <NewPaymentModal
          formOptions={payForm.options}
          fixedDirection="money_in"
          prefill={{ amount: payForm.invoice.balance, date: todayIso(), accountId: "", customerId: payForm.invoice.partyId ?? undefined, description: `Payment for invoice ${payForm.invoice.number}` }}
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
