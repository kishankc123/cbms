"use client";

import { useState, type ReactNode } from "react";
import { BillsTable, type BillsView } from "./bills-table";
import { ConsumablePurchaseForm } from "./consumable-purchase-form";
import { EditCashBillModal } from "./edit-cash-bill-modal";
import { ConfirmDialog } from "../sales/confirm-dialog";
import { ImportPurchases } from "./import/import-purchases";
import { TableSkeleton } from "@/components/ui/skeleton";
import { Tabs } from "@/components/ui/tabs";
import { useKept, useViewParam } from "@/components/ui/use-view-param";
import type { ConsumableFormData } from "@/lib/purchases/form-data";

const TABS = [
  { id: "invoices", label: "Invoices" },
  { id: "add", label: "Add New" },
  { id: "import", label: "Import Purchases" },
] as const;
export type ConsumableView = (typeof TABS)[number]["id"];

/** The server sends only what the open tab needs: the list for Invoices, the form's choices for Add New. */
export function ConsumablePurchaseTabs({ view, list, yearNote, form }: { view: ConsumableView; list: BillsView | null; /** Says which fiscal year the list shows. */ yearNote?: ReactNode; form: ConsumableFormData | null }) {
  const [tab, openTab] = useViewParam<ConsumableView>(view);
  const shownList = useKept(list);
  const [editingBillId, setEditingBillId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<ConsumableView | null>(null);

  function handleTabClick(next: ConsumableView) {
    if (next === tab) return;
    if (dirty) {
      setPendingTab(next);
      return;
    }
    openTab(next);
  }

  function confirmDiscardAndSwitch() {
    if (pendingTab) openTab(pendingTab);
    setPendingTab(null);
    setDirty(false);
  }

  return (
    <div className="space-y-4">
      <Tabs items={TABS.map((t) => ({ ...t }))} value={tab} onChange={(id) => handleTabClick(id as ConsumableView)} />

      {tab === "invoices" && yearNote}
      {tab === "invoices" && (shownList ? <BillsTable {...shownList} onEdit={setEditingBillId} /> : <TableSkeleton rows={10} />)}
      {tab === "import" && <ImportPurchases />}
      {tab === "add" &&
        (form ? (
          <ConsumablePurchaseForm
            vendors={form.vendors}
            categoryAccounts={form.categoryAccounts}
            cashBankAccounts={form.cashBankAccounts}
            vendorBalances={form.vendorBalances}
            vatRate={form.vatRate}
            stockItemNames={form.stockItemNames}
            onDirtyChange={setDirty}
            onFinished={() => openTab("invoices")}
          />
        ) : (
          <TableSkeleton />
        ))}

      {pendingTab && (
        <ConfirmDialog
          message="You have unsaved changes on this tab. Switch tabs and discard them?"
          onYes={confirmDiscardAndSwitch}
          onNo={() => setPendingTab(null)}
        />
      )}

      {editingBillId && <EditCashBillModal billId={editingBillId} onClose={() => setEditingBillId(null)} />}
    </div>
  );
}
