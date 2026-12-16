"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useProblem } from "@/components/problem-dialog";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { controlClass } from "@/components/ui/field";
import { DatePicker } from "@/components/calendar/date-picker";
import { todayIso } from "@/lib/calendar";
import { PurchaseGroupSelect } from "@/components/purchase-group-select";
import { hasGroups, startingGroup } from "@/lib/ledger/purchase-group-rules";
import type { CogsSwitchSummary } from "@/lib/inventory/cogs-switch";
import { getTrackCogsSummary, updateOverviewStockLosses, updateTrackInventory } from "../actions";
import { settingsCard } from "../ui";

const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// "Track COGS", one switch for the whole organization: are bill and invoice lines linked to stock items, with cost of goods sold worked out, or typed as
// text? Saved records keep the way they were entered.
export function TrackInventorySetting({ track, canEdit, stockLosses }: { track: boolean; canEdit: boolean; stockLosses: boolean }) {
  const router = useRouter();
  const ask = useConfirm();
  const toast = useToast();
  const { report, dialog } = useProblem();
  const [value, setValue] = useState(track);
  const [busy, setBusy] = useState(false);
  const [losses, setLosses] = useState(stockLosses);
  // Turning it off: what is already in the books, and what to do with the Inventory balance.
  const [leaving, setLeaving] = useState<CogsSwitchSummary | null>(null);
  const [moveToCost, setMoveToCost] = useState(false);
  const [moveDate, setMoveDate] = useState(todayIso());
  // What to do with the purchases still waiting for item details.
  const [recordPending, setRecordPending] = useState(true);
  const [pendingGroup, setPendingGroup] = useState("");

  async function save(next: boolean, moveStockToCostOn?: string, recordPendingIn?: string) {
    setBusy(true);
    try {
      const { left } = await updateTrackInventory({ track: next, ...(moveStockToCostOn ? { moveStockToCostOn } : {}), ...(recordPendingIn ? { recordPendingIn } : {}) });
      setValue(next);
      setLeaving(null);
      toast.success(next ? "Track COGS is on" : "Track COGS is off");
      if (left.length > 0) report(`Track COGS is off. ${count(left.length, "bill was", "bills were")} left waiting: ${left.map((l) => `${l.billNumber} (${l.reason})`).join(", ")}.`, null);
      router.refresh();
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not save the setting", null);
    } finally {
      setBusy(false);
    }
  }

  async function choose(next: boolean) {
    if (busy) return;
    if (next === value) return setLeaving(null);
    if (next) {
      const message =
        "Turn on Track COGS? New purchases and sales will be linked to stock items, and cost of goods sold worked out. Stock quantities do not include anything bought or sold while it was off: count your stock and enter stock adjustments before relying on them. Records saved while it was off stay as they are.";
      if (await ask(message, { confirmLabel: "Turn on" })) await save(true);
      return;
    }
    setBusy(true);
    try {
      const summary = await getTrackCogsSummary();
      setLeaving(summary);
      setRecordPending(true);
      setPendingGroup(startingGroup(summary.groups.choices));
      setMoveToCost(false);
      setMoveDate(todayIso());
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not check the books", null);
    } finally {
      setBusy(false);
    }
  }

  async function chooseLosses(next: boolean) {
    setBusy(true);
    try {
      await updateOverviewStockLosses({ value: next });
      setLosses(next);
      router.refresh();
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not save the setting", null);
    } finally {
      setBusy(false);
    }
  }

  const option = (next: boolean, title: string, text: string) => (
    <label className={`flex items-start gap-3 rounded border p-3 text-sm ${value === next ? "border-[var(--color-primary)] bg-[var(--surface-muted-bg)]" : "border-[var(--card-border)]"} ${canEdit ? "cursor-pointer" : "opacity-70"}`}>
      <input type="radio" name="trackInventory" checked={leaving ? !next : value === next} disabled={!canEdit || busy} onChange={() => choose(next)} className="mt-1" />
      <span>
        <span className="block font-medium text-[var(--text-primary)]">{title}</span>
        <span className="mt-0.5 block text-xs text-[var(--text-secondary)]">{text}</span>
      </span>
    </label>
  );

  const hasStock = Boolean(leaving && Math.abs(leaving.inventoryBalance) >= 0.005);

  return (
    <div className={`${settingsCard} !max-w-2xl`}>
      <p className="text-sm text-[var(--text-secondary)]">Whether the lines of your purchases and sales are linked to stock items. Purchases are entered under Consumable purchase and Stockable purchase either way.</p>
      <div className="space-y-2">
        {option(true, "Track COGS", "Stockable purchase and sales lines are picked from your items. Stock, average cost and cost of goods sold are worked out for you.")}
        {option(false, "Do not track COGS", "Stockable purchase and sales lines are typed as text. Purchases are booked at once to the group you choose (your groups under Cost of Goods Sold, or Purchases if you have none), no quantities or cost of goods sold are worked out, and the Overview shows total purchases. Supplier ledger, VAT, payments and payable ageing work as usual.")}
      </div>

      {leaving && (
        <section className="space-y-3 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] p-3 text-sm text-[var(--warning-text)]">
          <p className="font-medium">Before you turn Track COGS off</p>
          <ul className="list-disc space-y-1 pl-5 text-xs">
            <li>{count(leaving.itemPurchases, "stockable purchase was", "stockable purchases were")} entered with items. They stay as they are and are still edited with items.</li>
            {leaving.pendingPurchases > 0 && <li>{count(leaving.pendingPurchases, "purchase is", "purchases are")} still waiting for item details ({money(leaving.pendingAmount)}).</li>}
            <li>{count(leaving.stockSales, "sales invoice carries", "sales invoices carry")} a cost of goods sold. It stays, also when they are edited.</li>
            <li>The Inventory account holds {money(leaving.inventoryBalance)}.</li>
            <li>You can switch on any date, but a month with both methods mixes cost of goods sold and total purchases. Switching at the start of a period reads best.</li>
          </ul>
          {leaving.pendingPurchases > 0 && (
            <fieldset className="space-y-2 text-xs">
              <legend className="mb-1 font-medium">What should happen to the purchases waiting for item details?</legend>
              <label className="flex items-start gap-2">
                <input type="radio" name="pendingPurchases" className="mt-0.5" checked={recordPending} onChange={() => setRecordPending(true)} />
                <span>Record them as purchases on their own dates, so they count in your purchases and profit. They will not ask for items again.</span>
              </label>
              {recordPending && hasGroups(leaving.groups.choices) && (
                <label className="flex flex-wrap items-center gap-2 pl-6">
                  Group
                  <PurchaseGroupSelect value={pendingGroup} groups={leaving.groups} onChange={setPendingGroup} className={`${controlClass} !w-52`} />
                </label>
              )}
              <label className="flex items-start gap-2">
                <input type="radio" name="pendingPurchases" className="mt-0.5" checked={!recordPending} onChange={() => setRecordPending(false)} />
                <span>Leave them for now. They are not counted as purchases until you record them under Stockable purchase, where each bill can have its own group.</span>
              </label>
            </fieldset>
          )}
          {hasStock && (
            <fieldset className="space-y-2 text-xs">
              <legend className="mb-1 font-medium">What should happen to the Inventory balance?</legend>
              <label className="flex items-start gap-2">
                <input type="radio" name="inventoryBalance" className="mt-0.5" checked={!moveToCost} onChange={() => setMoveToCost(false)} />
                <span>Leave it as it is. It stays on the balance sheet until you change it.</span>
              </label>
              <label className="flex items-start gap-2">
                <input type="radio" name="inventoryBalance" className="mt-0.5" checked={moveToCost} onChange={() => setMoveToCost(true)} />
                <span>
                  Move it to cost: one voucher moves {money(leaving.inventoryBalance)} to Purchases and stock quantities become nil. Afterwards, bills and invoices that moved stock can no longer be edited or voided where that needs the goods to still be in stock.
                </span>
              </label>
              {moveToCost && (
                <label className="flex flex-wrap items-center gap-2 pl-6">
                  Voucher date
                  <DatePicker value={moveDate} onChange={setMoveDate} min={leaving.earliestMoveDate ?? undefined} max={todayIso()} className={`${controlClass} w-40`} />
                </label>
              )}
            </fieldset>
          )}
          <div className="flex gap-2">
            <Button variant="primary" loading={busy} onClick={() => {
              const record = leaving.pendingPurchases > 0 && recordPending;
              if (record && !pendingGroup) return report("Choose the group for the purchases waiting for item details.", null);
              void save(false, hasStock && moveToCost ? moveDate : undefined, record ? pendingGroup : undefined);
            }}>
              Turn off Track COGS
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setLeaving(null)}>
              Cancel
            </Button>
          </div>
        </section>
      )}

      {value && !leaving && (
        <label className="flex items-start gap-3 border-t border-[var(--card-border)] pt-3 text-sm">
          <input type="checkbox" checked={losses} disabled={!canEdit || busy} onChange={(e) => chooseLosses(e.target.checked)} className="mt-1" />
          <span>
            <span className="block font-medium text-[var(--text-primary)]">Count stock written off as cost of goods sold on the Overview</span>
            <span className="mt-0.5 block text-xs text-[var(--text-secondary)]">Off by default: stock counts that write goods off are shown as an expense. This only changes how the Overview groups them. Nothing posted changes, and profit is the same either way.</span>
          </span>
        </label>
      )}
      {dialog}
    </div>
  );
}
