"use client";

import { LINE_TREATMENTS, type LineTreatment } from "@/lib/purchases/vat-lines";

import { useMemo, useState } from "react";
import { useProblem } from "@/components/problem-dialog";
import { useRouter } from "next/navigation";
import { createItem, type BillingType, type CreatedItem, type ItemType } from "./actions";
import { SavedScreen } from "@/components/saved-screen";
import { Amount } from "@/components/ui/data-table";

import { AmountInput } from "@/components/ui/amount-input";
type Unit = { id: string; name: string };
type Group = { id: string; name: string };
type Category = { id: string; name: string; groupId: string };
type Account = { id: string; code: string; name: string };

// Independent of item type — shown the same way for Product, Service, SaaS and Other.
const BILLING_TYPE_OPTIONS: { value: BillingType; label: string }[] = [
  { value: "one_time", label: "One-time" },
  { value: "recurring", label: "Recurring" },
  { value: "subscription", label: "Subscription" },
  { value: "usage_based", label: "Usage-based" },
];

export function ItemAddForm({
  itemType = "product",
  rateLabel = "Selling price",
  units,
  groups = [],
  categories = [],
  accounts = [],
  costGroups = [],
  onCreated,
  onFinished,
  embedded,
}: {
  /** Product shows purchase price/margin/category; Service, SaaS and Other never carry a cost, so those fields are hidden. */
  itemType?: ItemType;
  /** "Selling price" for Product; a Service/SaaS/Other item calls this its billing rate instead. */
  rateLabel?: string;
  units: Unit[];
  groups?: Group[];
  categories?: Category[];
  accounts?: Account[];
  /** The groups under Cost of Goods Sold: where the cost of this item goes when it is sold. */
  costGroups?: Account[];
  /** Called with the saved item (used when the form is opened from a sales/purchase screen). */
  onCreated?: (item: CreatedItem) => void;
  /** A new item was saved and the person is finished adding: go back to the list. */
  onFinished?: () => void;
  /** Inside a dialog: no card border, and no separate "created" message. */
  embedded?: boolean;
}) {
  const isProduct = itemType === "product";
  const router = useRouter();
  const [name, setName] = useState("");
  const [unitId, setUnitId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [inventoryTracking, setInventoryTracking] = useState(true);
  const [billingType, setBillingType] = useState<BillingType>("one_time");
  const [revenueAccountId, setRevenueAccountId] = useState("");
  const [cogsAccountId, setCogsAccountId] = useState("");
  const [purchasePrice, setPurchasePrice] = useState("");
  const [sellingPrice, setSellingPrice] = useState("");
  const [purchaseVat, setPurchaseVat] = useState<LineTreatment>("taxable");
  const [saving, setSaving] = useState(false);
  const tracked = isProduct && inventoryTracking;
  // Problems are shown in a dialog that says why.
  const { report, dialog } = useProblem();
  const [saved, setSaved] = useState<{ name: string; unit: string; category: string; purchase: number; selling: number } | null>(null);

  const categoriesInGroup = useMemo(() => categories.filter((c) => c.groupId === groupId), [categories, groupId]);

  const purchase = parseFloat(purchasePrice) || 0;
  const selling = parseFloat(sellingPrice) || 0;
  const margin = selling - purchase;
  const marginPct = selling > 0 ? (margin / selling) * 100 : 0;

  function handleGroupChange(value: string) {
    setGroupId(value);
    setCategoryId("");
  }

  // Starts the next item: blank, or (same category) with the category, unit and how it is tracked and billed kept.
  function resetForm(keepCategory: boolean) {
    setName("");
    setPurchasePrice("");
    setSellingPrice("");
    if (!keepCategory) {
      setUnitId("");
      setGroupId("");
      setCategoryId("");
      setInventoryTracking(true);
      setBillingType("one_time");
      setRevenueAccountId("");
      setCogsAccountId("");
    }
  }

  async function handleSave() {
    if (!name.trim()) {
      report("Item name is required.", null);
      return;
    }
    setSaving(true);
    try {
      const created = await createItem({ name, itemType, inventoryTracking, billingType, revenueAccountId: revenueAccountId || null, cogsAccountId: cogsAccountId || null, unitId, categoryId, purchasePrice: purchase, sellingPrice: selling, purchaseVatTreatment: purchaseVat });
      if (onCreated) {
        resetForm(false);
        onCreated(created);
      } else {
        setSaved({ name: name.trim(), unit: units.find((u) => u.id === unitId)?.name ?? "", category: categories.find((c) => c.id === categoryId)?.name ?? "", purchase, selling });
      }
      router.refresh();
    } catch (e) {
      report(e instanceof Error ? e.message : "Failed to save", null);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={embedded ? "space-y-4" : "max-w-xl space-y-4 rounded-lg border border-gray-200 bg-white p-5"}>
      <div>
        <label className="block text-xs text-gray-500 mb-1">Name</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3 w-full"
        />
      </div>
      <div className="grid grid-cols-2 gap-4">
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
        <div>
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
            <div>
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
              <div>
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
        <div>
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
          <div>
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

      <div className="flex items-center justify-end gap-3">
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-[5px] text-[13px] font-medium text-[var(--on-accent)] transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50"
        >
          {saving ? "Saving..." : "+ Add item"}
        </button>
      </div>

      {saved && (
        <SavedScreen
          title="Item saved"
          number={saved.name}
          noun="has been created."
          sameLabel="Add another, same category"
          rows={[
            ...(saved.category ? [{ label: "Category", value: saved.category }] : []),
            ...(saved.unit ? [{ label: "Unit", value: saved.unit }] : []),
            ...(isProduct && saved.purchase > 0 ? [{ label: "Purchase price", value: <Amount value={saved.purchase} /> }] : []),
            { label: rateLabel, value: <Amount value={saved.selling} /> },
          ]}
          onDone={() => {
            resetForm(false);
            setSaved(null);
            onFinished?.();
          }}
          onAnother={() => {
            resetForm(false);
            setSaved(null);
          }}
          onSameDate={() => {
            resetForm(true);
            setSaved(null);
          }}
        />
      )}
      {dialog}
    </div>
  );
}
