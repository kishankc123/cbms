"use client";

import { useEffect, useState } from "react";
import { getPurchaseInvoiceForEdit, type PurchaseInvoiceEditData } from "./actions";
import { PurchaseInvoiceForm } from "./purchase-invoice-form";
import type { PurchaseGroups } from "@/lib/ledger/cost-groups";
import { isItemPurchase } from "@/lib/inventory/record-method";

type Vendor = { id: string; name: string };
type Item = { id: string; name: string; purchasePrice: string };
type CashBankGroup = { id: string; code: string; name: string; children: { id: string; code: string; name: string }[] };

export function EditPurchaseInvoiceModal({
  billId,
  vendors,
  items,
  groups,
  suggestions,
  cashBankAccounts,
  vatRate,
  onClose,
}: {
  billId: string;
  vendors: Vendor[];
  items: Item[];
  groups: PurchaseGroups;
  suggestions: Item[];
  cashBankAccounts: CashBankGroup[];
  vatRate: number;
  onClose: () => void;
}) {
  const [data, setData] = useState<PurchaseInvoiceEditData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPurchaseInvoiceForEdit(billId)
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((e) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : "Failed to load invoice");
      });
    return () => {
      cancelled = true;
    };
  }, [billId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto py-8">
      <div className="absolute inset-0 bg-[var(--bg-overlay)]" onClick={onClose} />

      <div className="relative w-full max-w-4xl rounded-[var(--radius-modal)] border border-line bg-surface p-5 shadow-[var(--shadow-modal)] space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-gray-900">{data?.detailsPending ? "Add item details" : "Edit invoice"}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600">
            ✕
          </button>
        </div>

        {loadError && <p className="text-sm text-red-600">{loadError}</p>}
        {!data && !loadError && <p className="text-sm text-gray-500">Loading...</p>}

        {data && (
          <PurchaseInvoiceForm
            vendors={vendors}
            items={items}
            // The bill is edited the way it was saved, whatever Track COGS says now.
            typed={!isItemPurchase(data)}
            groups={groups}
            suggestions={suggestions}
            cashBankAccounts={cashBankAccounts}
            vatRate={vatRate}
            initial={{
              billId: data.billId,
              invoiceNumber: data.invoiceNumber,
              invoiceDate: data.invoiceDate,
              dueDate: data.dueDate,
              billAvailable: data.billAvailable,
              vendorId: data.vendorId,
              billType: data.billType,
              lines: data.lineItems,
              payments: data.payments,
              pendingTotal: data.detailsPending ? data.recordedTotal : null,
              reconciled: data.reconciled,
            }}
            onDone={onClose}
          />
        )}
      </div>
    </div>
  );
}
