"use client";

import { useEffect, useState } from "react";
import { openCashPurchaseForEdit, type CashPurchaseEditData } from "./actions";
import { ConsumablePurchaseForm } from "./consumable-purchase-form";
import type { ConsumableFormData } from "@/lib/purchases/form-data";

// Editing a consumable bill uses the same form as adding one, filled in with the bill.
export function EditCashBillModal({ billId, onClose }: { billId: string; onClose: () => void }) {
  const [data, setData] = useState<CashPurchaseEditData | null>(null);
  const [options, setOptions] = useState<ConsumableFormData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    openCashPurchaseForEdit(billId)
      .then(({ bill, options: choices }) => {
        if (cancelled) return;
        setData(bill);
        setOptions(choices);
      })
      .catch((e) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : "Failed to load bill");
      });
    return () => {
      cancelled = true;
    };
  }, [billId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto py-8">
      <div className="absolute inset-0 bg-[var(--bg-overlay)]" onClick={onClose} />

      <div className="relative w-full max-w-5xl space-y-4 rounded-[var(--radius-modal)] border border-line bg-surface p-5 shadow-[var(--shadow-modal)]">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-gray-900">Edit consumable purchase</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600">
            ✕
          </button>
        </div>

        {loadError && <p className="text-sm text-red-600">{loadError}</p>}
        {!data && !loadError && <p className="text-sm text-gray-500">Loading...</p>}

        {data && options && (
          <ConsumablePurchaseForm
            vendors={options.vendors}
            categoryAccounts={options.editCategoryAccounts}
            cashBankAccounts={options.cashBankAccounts}
            vendorBalances={options.vendorBalances}
            vatRate={options.vatRate}
            stockItemNames={options.stockItemNames}
            initial={{
              billId: data.billId,
              billNumber: data.billNumber,
              billDate: data.billDate,
              vendorId: data.vendorId ?? "",
              billType: data.billType,
              billAvailable: data.billAvailable,
              lines: data.lines,
              payments: data.payments,
              projectId: data.projectId,
              reconciled: data.reconciled,
            }}
            onDone={onClose}
          />
        )}
      </div>
    </div>
  );
}
