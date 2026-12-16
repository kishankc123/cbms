"use client";

import { useState, type ReactNode } from "react";
import { BillsTable } from "./bills-table";
import { StatusPill } from "@/components/ui/status-pill";
import { Button } from "@/components/ui/button";
import type { PurchaseGroups } from "@/lib/ledger/cost-groups";
import type { WaitingPurchase } from "@/lib/purchases/pending-to-groups";
import { WaitingPurchasesModal } from "./waiting-purchases-modal";
import { PurchaseInvoiceForm } from "./purchase-invoice-form";
import { EditPurchaseInvoiceModal } from "./edit-purchase-invoice-modal";
import { ConfirmDialog } from "../sales/confirm-dialog";
import { AmountPurchaseGrid } from "./amount-purchase-grid";
import { ImportItems } from "./import/import-items";

type Vendor = { id: string; name: string };
type Item = { id: string; name: string; purchasePrice: string; purchaseVatTreatment?: string; cogsAccountId?: string | null };
type CashBankGroup = { id: string; code: string; name: string; children: { id: string; code: string; name: string }[] };
type Bill = {
  id: string;
  billNumber: string;
  vendorId: string | null;
  description: string | null;
  billDate: string;
  total: string;
  status: string;
  detailsPending?: boolean;
};

const TABS = [
  { id: "invoices", label: "Invoices" },
  { id: "single", label: "Single invoice" },
  { id: "multi", label: "Multi-invoice" },
  { id: "import", label: "Import purchases" },
] as const;

type TabId = (typeof TABS)[number]["id"];

export function StockableTabs({
  vendors,
  bills,
  yearNote,
  waiting,
  paymentModes,
  items,
  trackCogs,
  suggestions,
  groups,
  lastGroups,
  cashBankAccounts,
  vendorBalances,
  vatRate,
}: {
  vendors: Vendor[];
  bills: Bill[];
  /** Says which fiscal year the list shows. */
  yearNote?: ReactNode;
  /** The purchases, of any year, recorded by amount and waiting for their item details. */
  waiting: WaitingPurchase[];
  paymentModes: Record<string, string[]>;
  items: Item[];
  /** Whether new lines are picked as stock items. Off: they are typed, and booked to a purchase group. */
  trackCogs: boolean;
  suggestions: Item[];
  /** Where typed purchases are booked, and the group last used for each supplier. */
  groups: PurchaseGroups;
  lastGroups: Record<string, string>;
  cashBankAccounts: CashBankGroup[];
  vendorBalances: Record<string, number>;
  vatRate: number;
}) {
  const [tab, setTab] = useState<TabId>("invoices");
  const [editingBillId, setEditingBillId] = useState<string | null>(null);
  // With Track COGS off: the waiting bills being recorded as purchases, all of them or the one picked in the list.
  const [recording, setRecording] = useState<WaitingPurchase[] | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<TabId | null>(null);

  function handleTabClick(next: TabId) {
    if (next === tab) return;
    if (dirty) {
      setPendingTab(next);
      return;
    }
    setTab(next);
  }

  function confirmDiscardAndSwitch() {
    if (pendingTab) setTab(pendingTab);
    setPendingTab(null);
    setDirty(false);
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-1 overflow-x-auto border-b border-line">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => handleTabClick(t.id)}
            className={`relative inline-flex h-9 items-center whitespace-nowrap border-b-2 px-3 text-[13px] transition-colors ${tab === t.id ? "border-accent font-medium text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {!trackCogs && waiting.length > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[13px]">
          <StatusPill tone="pending">Not in purchases</StatusPill>
          <span className="flex-1 text-ink">
            {waiting.length === 1 ? "1 bill was" : `${waiting.length} bills were`} entered while Track COGS was on and never got item details, so {waiting.length === 1 ? "it is" : "they are"} not counted in your purchases or profit.
          </span>
          <Button variant="primary" className="shrink-0" onClick={() => setRecording(waiting)}>
            Record as purchases
          </Button>
        </div>
      )}

      {trackCogs && waiting.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[13px]">
          <StatusPill tone="pending">Details pending</StatusPill>
          <span className="text-ink">
            {waiting.length === 1 ? "1 purchase is" : `${waiting.length} purchases are`} waiting for item details. Stock and cost of goods sold do not change for them until the items are added.
          </span>
          {tab !== "invoices" && (
            <button type="button" onClick={() => handleTabClick("invoices")} className="ml-auto text-accent hover:underline">
              Show them
            </button>
          )}
        </div>
      )}

      {tab === "invoices" && yearNote}
      {tab === "invoices" && <BillsTable vendors={vendors} bills={bills} paymentModes={paymentModes} onEdit={setEditingBillId} onRecord={trackCogs ? undefined : (id) => setRecording(waiting.filter((w) => w.id === id))} markStock={!trackCogs} />}
      {tab === "single" && (
        <PurchaseInvoiceForm
          vendors={vendors}
          items={items}
          typed={!trackCogs}
          groups={groups}
          lastGroups={lastGroups}
          suggestions={suggestions}
          cashBankAccounts={cashBankAccounts}
          vatRate={vatRate}
          onDirtyChange={setDirty}
          onFinished={() => setTab("invoices")}
        />
      )}

      {tab === "multi" && <AmountPurchaseGrid vendors={vendors} groups={groups} lastGroups={lastGroups} cashBankAccounts={cashBankAccounts} vendorBalances={vendorBalances} vatRate={vatRate} pending={trackCogs} onDirtyChange={setDirty} />}

      {tab === "import" && <ImportItems />}

      {pendingTab && (
        <ConfirmDialog
          message="You have unsaved changes on this tab. Switch tabs and discard them?"
          onYes={confirmDiscardAndSwitch}
          onNo={() => setPendingTab(null)}
        />
      )}

      {recording && recording.length > 0 && <WaitingPurchasesModal waiting={recording} vendors={vendors} groups={groups} lastGroups={lastGroups} onClose={() => setRecording(null)} />}

      {editingBillId && (
        <EditPurchaseInvoiceModal
          billId={editingBillId}
          vendors={vendors}
          items={items}
          groups={groups}
          suggestions={suggestions}
          cashBankAccounts={cashBankAccounts}
          vatRate={vatRate}
          onClose={() => setEditingBillId(null)}
        />
      )}
    </div>
  );
}
