"use client";

import { useState } from "react";
import { InvoiceForm } from "./invoice-form";
import { SingleInvoiceForm } from "./single-invoice-form";
import { ConfirmDialog } from "./confirm-dialog";
import { ImportSales } from "./import/import-sales";

type Customer = { id: string; name: string };
type Item = { id: string; name: string; sellingPrice: string };
type CashBankGroup = { id: string; code: string; name: string; children: { id: string; code: string; name: string }[] };
type InvoiceNumbering = { prefix: string; suffix: string; format: string; nextSequence: number };

const TABS = [
  { id: "single", label: "Single Invoice" },
  { id: "multi", label: "Multi-Invoice" },
  { id: "import", label: "Import Sales" },
] as const;

type TabId = (typeof TABS)[number]["id"];

export function SalesEntryTabs({
  draftScope,
  customers,
  items,
  trackCogs,
  vatRate,
  cashBankAccounts,
  customerBalances,
  invoiceNumbering,
  nextInvoiceNumber,
}: {
  /** Names this person's saved drafts (organization and user), so unsaved entries survive a reload. */
  draftScope: string;
  customers: Customer[];
  items: Item[];
  trackCogs: boolean;
  vatRate: number;
  cashBankAccounts: CashBankGroup[];
  customerBalances: Record<string, number>;
  invoiceNumbering: InvoiceNumbering;
  nextInvoiceNumber: string;
}) {
  const [tab, setTab] = useState<TabId>("single");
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

      {tab === "single" && (
        <SingleInvoiceForm
          customers={customers}
          items={items}
          trackCogs={trackCogs}
          cashBankAccounts={cashBankAccounts}
          customerBalances={customerBalances}
          vatRate={vatRate}
          nextInvoiceNumber={nextInvoiceNumber}
          draftKey={draftScope}
          onDirtyChange={setDirty}
        />
      )}

      {tab === "multi" && (
        <InvoiceForm
          customers={customers}
          vatRate={vatRate}
          cashBankAccounts={cashBankAccounts}
          customerBalances={customerBalances}
          invoiceNumbering={invoiceNumbering}
          draftKey={draftScope}
          onDirtyChange={setDirty}
        />
      )}

      {tab === "import" && <ImportSales />}

      {pendingTab && (
        <ConfirmDialog
          message="You have unsaved changes on this tab. They stay saved as a draft in this browser, so you can restore them when you come back. Switch tabs?"
          onYes={confirmDiscardAndSwitch}
          onNo={() => setPendingTab(null)}
        />
      )}
    </div>
  );
}
