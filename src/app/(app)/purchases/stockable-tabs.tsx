"use client";

import { useState, type ReactNode } from "react";
import { BillsTable, type BillsView } from "./bills-table";
import { StatusPill } from "@/components/ui/status-pill";
import { Button } from "@/components/ui/button";
import { TableSkeleton } from "@/components/ui/skeleton";
import { Tabs } from "@/components/ui/tabs";
import { useKept, useViewParam } from "@/components/ui/use-view-param";
import { useProblem } from "@/components/problem-dialog";
import type { StockableFormData } from "@/lib/purchases/form-data";
import type { WaitingPurchase } from "@/lib/purchases/pending-to-groups";
import { getStockableFormOptions } from "./actions";
import { WaitingPurchasesModal } from "./waiting-purchases-modal";
import { PurchaseInvoiceForm } from "./purchase-invoice-form";
import { EditPurchaseInvoiceModal } from "./edit-purchase-invoice-modal";
import { ConfirmDialog } from "../sales/confirm-dialog";
import { AmountPurchaseGrid } from "./amount-purchase-grid";
import { ImportItems } from "./import/import-items";

const TABS = [
  { id: "invoices", label: "Invoices" },
  { id: "single", label: "Single invoice" },
  { id: "multi", label: "Multi-invoice" },
  { id: "import", label: "Import purchases" },
] as const;
export type StockableView = (typeof TABS)[number]["id"];

/** The server sends only what the open tab needs: the list for Invoices, the forms' choices for the two entry tabs. */
export function StockableTabs({
  view,
  list,
  yearNote,
  form,
  waiting,
  trackCogs,
}: {
  view: StockableView;
  list: BillsView | null;
  /** Says which fiscal year the list shows. */
  yearNote?: ReactNode;
  form: StockableFormData | null;
  /** The purchases, of any year, recorded by amount and waiting for their item details. */
  waiting: WaitingPurchase[];
  /** Whether new lines are picked as stock items. Off: they are typed, and booked to a purchase group. */
  trackCogs: boolean;
}) {
  const [tab, openTab] = useViewParam<StockableView>(view);
  const shownList = useKept(list);
  const [editingBillId, setEditingBillId] = useState<string | null>(null);
  // With Track COGS off: the waiting bills being recorded as purchases, all of them or the one picked in the list.
  const [recording, setRecording] = useState<{ bills: WaitingPurchase[]; options: StockableFormData } | null>(null);
  const [opening, setOpening] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<{ tab: StockableView; filter?: Record<string, string> } | null>(null);
  const { report, dialog } = useProblem();

  function goTo(next: StockableView, filter?: Record<string, string>) {
    if (next === tab && !filter) return;
    if (dirty) {
      setPendingTab({ tab: next, filter });
      return;
    }
    openTab(next, filter);
  }

  function confirmDiscardAndSwitch() {
    if (pendingTab) openTab(pendingTab.tab, pendingTab.filter);
    setPendingTab(null);
    setDirty(false);
  }

  async function record(bills: WaitingPurchase[]) {
    if (bills.length === 0 || opening) return;
    setOpening(true);
    try {
      setRecording({ bills, options: form ?? (await getStockableFormOptions()) });
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not open the bills", null);
    } finally {
      setOpening(false);
    }
  }

  const showWaiting = (
    <button type="button" onClick={() => goTo("invoices", { status: "pending" })} className="text-accent hover:underline">
      Show them
    </button>
  );

  return (
    <div className="space-y-4">
      <Tabs items={TABS.map((t) => ({ ...t }))} value={tab} onChange={(id) => goTo(id as StockableView)} />

      {!trackCogs && waiting.length > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[13px]">
          <StatusPill tone="pending">Not in purchases</StatusPill>
          <span className="flex-1 text-ink">
            {waiting.length === 1 ? "1 bill was" : `${waiting.length} bills were`} entered while Track COGS was on and never got item details, so {waiting.length === 1 ? "it is" : "they are"} not counted in your purchases or profit.
          </span>
          <Button variant="primary" className="shrink-0" disabled={opening} onClick={() => void record(waiting)}>
            {opening ? "Opening…" : "Record as purchases"}
          </Button>
        </div>
      )}

      {trackCogs && waiting.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[13px]">
          <StatusPill tone="pending">Details pending</StatusPill>
          <span className="flex-1 text-ink">
            {waiting.length === 1 ? "1 purchase is" : `${waiting.length} purchases are`} waiting for item details. Stock and cost of goods sold do not change for them until the items are added.
          </span>
          {showWaiting}
        </div>
      )}

      {tab === "invoices" && yearNote}
      {tab === "invoices" &&
        (shownList ? (
          <BillsTable {...shownList} onEdit={setEditingBillId} onRecord={trackCogs ? undefined : (id) => void record(waiting.filter((w) => w.id === id))} markStock={!trackCogs} offerPending={waiting.length > 0} />
        ) : (
          <TableSkeleton rows={10} />
        ))}
      {(tab === "single" || tab === "multi") && !form && <TableSkeleton />}
      {tab === "single" && form && (
        <PurchaseInvoiceForm
          vendors={form.vendors}
          items={form.items}
          typed={!trackCogs}
          groups={form.groups}
          lastGroups={form.lastGroups}
          suggestions={form.suggestions}
          cashBankAccounts={form.cashBankAccounts}
          vatRate={form.vatRate}
          onDirtyChange={setDirty}
          onFinished={() => openTab("invoices")}
        />
      )}

      {tab === "multi" && form && <AmountPurchaseGrid vendors={form.vendors} groups={form.groups} lastGroups={form.lastGroups} cashBankAccounts={form.cashBankAccounts} vendorBalances={form.vendorBalances} vatRate={form.vatRate} pending={trackCogs} onDirtyChange={setDirty} />}

      {tab === "import" && <ImportItems />}

      {pendingTab && (
        <ConfirmDialog
          message="You have unsaved changes on this tab. Switch tabs and discard them?"
          onYes={confirmDiscardAndSwitch}
          onNo={() => setPendingTab(null)}
        />
      )}

      {recording && <WaitingPurchasesModal waiting={recording.bills} vendors={recording.options.vendors} groups={recording.options.groups} lastGroups={recording.options.lastGroups} onClose={() => setRecording(null)} />}

      {editingBillId && <EditPurchaseInvoiceModal billId={editingBillId} onClose={() => setEditingBillId(null)} />}
      {dialog}
    </div>
  );
}
