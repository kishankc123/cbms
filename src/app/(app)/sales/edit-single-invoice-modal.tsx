"use client";

import { useEffect, useState } from "react";
import { getSalesFormOptions, getSalesInvoiceForEdit, type SingleInvoiceEditData } from "./actions";
import { SingleInvoiceForm } from "./single-invoice-form";
import type { SalesFormData } from "@/lib/sales/entry-data";

export function EditSingleInvoiceModal({
  invoiceId,
  onClose,
}: {
  invoiceId: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<{ invoice: SingleInvoiceEditData; options: SalesFormData } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getSalesInvoiceForEdit(invoiceId), getSalesFormOptions()])
      .then(([invoice, options]) => {
        if (!cancelled) setData({ invoice, options });
      })
      .catch((e) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : "Failed to load invoice");
      });
    return () => {
      cancelled = true;
    };
  }, [invoiceId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto py-8">
      <div className="absolute inset-0 bg-[var(--bg-overlay)]" onClick={onClose} />

      <div className="relative w-full max-w-4xl rounded-[var(--radius-modal)] border border-line bg-surface p-5 shadow-[var(--shadow-modal)] space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-gray-900">Edit invoice</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600">
            ✕
          </button>
        </div>

        {loadError && <p className="text-sm text-red-600">{loadError}</p>}
        {!data && !loadError && <p className="text-sm text-gray-500">Loading...</p>}

        {data && (
          <SingleInvoiceForm
            {...data.options}
            initial={{
              invoiceId: data.invoice.invoiceId,
              invoiceNumber: data.invoice.invoiceNumber,
              invoiceDate: data.invoice.invoiceDate,
              dueDate: data.invoice.dueDate,
              customerId: data.invoice.customerId,
              billType: data.invoice.billType,
              revenueAccountId: data.invoice.revenueAccountId,
              projectId: data.invoice.projectId,
              lines: data.invoice.lines,
              payments: data.invoice.payments,
              reconciled: data.invoice.reconciled,
            }}
            onDone={onClose}
          />
        )}
      </div>
    </div>
  );
}
