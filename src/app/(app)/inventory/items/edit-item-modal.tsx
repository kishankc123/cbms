"use client";

import { LINE_TREATMENTS, isTreatment, type LineTreatment } from "@/lib/purchases/vat-lines";

import { useEffect, useMemo, useState } from "react";
import { useProblem } from "@/components/problem-dialog";
import { useRouter } from "next/navigation";
import { updateItem, type BillingType, type ItemType } from "./actions";

import { AmountInput } from "@/components/ui/amount-input";
type Unit = { id: string; name: string };
type Group = { id: string; name: string };
type Category = { id: string; name: string; groupId: string };
type Account = { id: string; code: string; name: string };
type Item = {
  id: string;
  name: string;
  unitId: string | null;
  categoryId: string | null;
  purchasePrice: string;
  sellingPrice: string;
  inventoryTracking: boolean;
  billingType: BillingType;
  revenueAccountId: string | null;
  cogsAccountId: string | null;
  purchaseVatTreatment?: string;
};

// Independent of item type — shown the same way for Product, Service, SaaS and Other.
const BILLING_TYPE_OPTIONS: { value: BillingType; label: string }[] = [
  { value: "one_time", label: "One-time" },
  { value: "recurring", label: "Recurring" },
  { value: "subscription", label: "Subscription" },
  { value: "usage_based", label: "Usage-based" },
];

export function EditItemModal({
  itemType = "product",
  rateLabel = "Selling price",
  item,
  units,
  groups = [],
  categories = [],
  accounts = [],
  costGroups = [],
  onClose,
}: {
  itemType?: ItemType;
  rateLabel?: string;
  item: Item;
  units: Unit[];
  groups?: Group[];
  categories?: Category[];
  accounts?: Account[];
  costGroups?: Account[];
  onClose: () => void;
}) {
  const isProduct = itemType === "product";
  const router = useRouter();
  const initialCategory = categories.find((c) => c.id === item.categoryId);

  const [name, setName] = useState(item.name);
  const [unitId, setUnitId] = useState(item.unitId ?? "");
  const [groupId, setGroupId] = useState(initialCategory?.groupId ?? "");
  const [categoryId, setCategoryId] = useState(item.categoryId ?? "");
  const [inventoryTracking, setInventoryTracking] = useState(item.inventoryTracking);
  const [billingType, setBillingType] = useState<BillingType>(item.billingType);
  const [revenueAccountId, setRevenueAccountId] = useState(item.revenueAccountId ?? "");
  const [cogsAccountId, setCogsAccountId] = useState(item.cogsAccountId ?? "");
  const [purchasePrice, setPurchasePrice] = useState(item.purchasePrice);
  const [purchaseVat, setPurchaseVat] = useState<LineTreatment>(isTreatment(item.purchaseVatTreatment) ? item.purchaseVatTreatment : "taxable");
  const [sellingPrice, setSellingPrice] = useState(item.sellingPrice);
  const [saving, setSaving] = useState(false);
  // Problems are shown in a dialog that says why.
  const { report, dialog } = useProblem();
  const tracked = isProduct && inventoryTracking;

  const categoriesInGroup = useMemo(() => categories.filter((c) => c.groupId === groupId), [categories, groupId]);

  const purchase = parseFloat(purchasePrice) || 0;
  const selling = parseFloat(sellingPrice) || 0;
  const margin = selling - purchase;
  const marginPct = selling > 0 ? (margin / selling) * 100 : 0;

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  function handleGroupChange(value: string) {
    setGroupId(value);
    setCategoryId("");
  }

  async function handleSave() {
    if (!name.trim()) {
      report("Item name is required.", null);
      return;
    }
    setSaving(true);
    try {
      await updateItem({
        itemId: item.id,
        name,
        unitId,
        categoryId,
        inventoryTracking,
        billingType,
        revenueAccountId: revenueAccountId || null,
        cogsAccountId: cogsAccountId || null,
        purchasePrice: purchase,
        sellingPrice: selling,
        purchaseVatTreatment: purchaseVat,
      });
      router.refresh();
      onClose();
    } catch (e) {
      report(e instanceof Error ? e.message : "Failed to save", null);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-[var(--bg-overlay)]" onClick={onClose} />

      <div className="relative w-full max-w-md rounded-[var(--radius-modal)] border border-line bg-surface p-5 shadow-[var(--shadow-modal)] space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-gray-900">Edit item</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600">
            ✕
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1">Unit</label>
              <select
                value={unitId}
                onChange={(e) => setUnitId(e.target.value)}
                className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
              >
                <option value="">Select unit</option>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Billing type</label>
              <select
                value={billingType}
                onChange={(e) => setBillingType(e.target.value as BillingType)}
                className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
              >
                {BILLING_TYPE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-2">
              <label className="block text-xs text-gray-500 mb-1">Revenue account</label>
              <select
                value={revenueAccountId}
                onChange={(e) => setRevenueAccountId(e.target.value)}
                className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
              >
                <option value="">Use default (Sales Revenue)</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </select>
            </div>
            {isProduct && (
              <>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Group</label>
                  <select
                    value={groupId}
                    onChange={(e) => handleGroupChange(e.target.value)}
                    className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
                  >
                    <option value="">Select group</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="block text-xs text-gray-500 mb-1">Category</label>
                  <select
                    value={categoryId}
                    onChange={(e) => setCategoryId(e.target.value)}
                    disabled={!groupId}
                    className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
                  >
                    <option value="">Select category</option>
                    {categoriesInGroup.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Track inventory</label>
                  <select
                    value={inventoryTracking ? "yes" : "no"}
                    onChange={(e) => setInventoryTracking(e.target.value === "yes")}
                    className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
                  >
                    <option value="yes">Yes — moves stock, carries a cost</option>
                    <option value="no">No — e.g. a digital download</option>
                  </select>
                </div>
                {tracked && (
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Standard purchase price (excl. tax)</label>
                    <AmountInput bare
                      type="number"
                      step="0.01"
                      min="0"
                      value={purchasePrice}
                      onChange={(e) => setPurchasePrice(e.target.value)}
                      className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
                    />
                  </div>
                )}
              </>
            )}
            {tracked && costGroups.length > 0 && (
              <div className="col-span-2">
                <label className="block text-xs text-gray-500 mb-1">Cost group when sold</label>
                <select
                  value={cogsAccountId}
                  onChange={(e) => setCogsAccountId(e.target.value)}
                  className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent w-full"
                >
                  <option value="">Use default (Cost of Goods Sold)</option>
                  {costGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {tracked && (
              <div>
                <label className="block text-xs text-gray-500 mb-1">VAT when bought</label>
                <select
                  value={purchaseVat}
                  onChange={(e) => setPurchaseVat(e.target.value as LineTreatment)}
                  className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent w-full"
                >
                  {LINE_TREATMENTS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className={isProduct ? "" : "col-span-2"}>
              <label className="block text-xs text-gray-500 mb-1">{rateLabel}</label>
              <AmountInput bare
                type="number"
                step="0.01"
                min="0"
                value={sellingPrice}
                onChange={(e) => setSellingPrice(e.target.value)}
                className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
              />
            </div>
            {tracked && (
              <div className="col-span-2">
                <label className="block text-xs text-gray-500 mb-1">Profit margin</label>
                <input
                  type="text"
                  readOnly
                  value={margin.toFixed(2)}
                  className="w-full rounded border border-gray-300 bg-gray-50 px-2 py-1.5 text-sm text-gray-700"
                />
                <p className="mt-1 text-xs text-gray-500">Margin: {marginPct.toFixed(2)}%</p>
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded px-4 py-1.5 text-sm text-gray-600 hover:bg-gray-100">
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save"}
          </button>
        </div>
      </div>
      {dialog}
    </div>
  );
}
