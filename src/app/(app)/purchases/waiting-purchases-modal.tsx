"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useProblem } from "@/components/problem-dialog";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { controlClass } from "@/components/ui/field";
import { D } from "@/components/calendar/date-text";
import { PurchaseGroupSelect } from "@/components/purchase-group-select";
import { hasGroups, startingGroup } from "@/lib/ledger/purchase-group-rules";
import type { PurchaseGroups } from "@/lib/ledger/cost-groups";
import type { WaitingPurchase } from "@/lib/purchases/pending-to-groups";
import { recordWaitingAsPurchases } from "./actions";

const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const CHUNK = 5;
const th = "whitespace-nowrap border-b border-line bg-app px-2.5 py-1.5 text-left text-xs font-medium text-ink-2";
const td = "border-b border-line px-2.5 py-1.5";

// Track COGS is off, so nobody will add items to these bills: each goes to a purchase group as it is. This window is also the confirmation, so it says
// how many, how much, and what does not change.
export function WaitingPurchasesModal({ waiting, vendors, groups, lastGroups, onClose }: { waiting: WaitingPurchase[]; vendors: { id: string; name: string }[]; groups: PurchaseGroups; lastGroups: Record<string, string>; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { report, dialog } = useProblem();
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [left, setLeft] = useState<{ billNumber: string; reason: string }[] | null>(null);
  const showGroups = hasGroups(groups.choices);
  const groupOf = (w: WaitingPurchase) => picked[w.id] ?? startingGroup(groups.choices, lastGroups[w.vendorId ?? ""]);
  const total = waiting.reduce((s, w) => s + w.amount, 0);
  const nameOf = new Map(vendors.map((v) => [v.id, v.name]));

  async function save() {
    const missing = waiting.find((w) => !groupOf(w));
    if (missing) return report(`Choose a group for bill ${missing.billNumber}.`, null);
    setBusy(true);
    try {
      // A few at a time, so a long list never has to fit in one request.
      const picks = waiting.map((w) => ({ billId: w.id, categoryId: groupOf(w) }));
      const r = { moved: 0, amount: 0, left: [] as { billNumber: string; reason: string }[] };
      for (let i = 0; i < picks.length; i += CHUNK) {
        setDone(i);
        const part = await recordWaitingAsPurchases({ picks: picks.slice(i, i + CHUNK) });
        r.moved += part.moved;
        r.amount += part.amount;
        r.left.push(...part.left);
      }
      if (r.moved > 0) toast.success(`${r.moved} ${r.moved === 1 ? "bill" : "bills"} recorded as purchases, ${money(r.amount)}`);
      router.refresh();
      if (r.left.length > 0) setLeft(r.left);
      else onClose();
    } catch (e) {
      router.refresh(); // what was recorded before the problem leaves the list
      report(e instanceof Error ? e.message : "Could not record the purchases", null);
    } finally {
      setBusy(false);
    }
  }

  if (left) {
    return (
      <Modal title="Some bills were left as they are" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Close</Button>}>
        <ul className="space-y-1 text-[13px] text-ink">
          {left.map((l) => (
            <li key={l.billNumber}>
              Bill {l.billNumber}: {l.reason}.
            </li>
          ))}
        </ul>
      </Modal>
    );
  }

  return (
    <Modal
      title="Record as purchases"
      description={`${waiting.length} ${waiting.length === 1 ? "bill" : "bills"}, ${money(total)} in total`}
      size="lg"
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={busy}>
            {busy && waiting.length > CHUNK ? `Recording ${done} of ${waiting.length}` : waiting.length === 1 ? "Record 1 bill" : `Record ${waiting.length} bills`}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[13px] text-ink-2">
          Each amount moves to {showGroups ? "the group you choose" : "Purchases"} on the bill&apos;s own date, so it counts in your purchases and in profit. Bill numbers, supplier balances, VAT and payments do not change. These bills will not ask for items again, even if Track COGS is turned on later.
        </p>
        {showGroups && waiting.length > 1 && (
          <label className="flex flex-wrap items-center gap-2 text-[13px] text-ink">
            Put all of them in
            <PurchaseGroupSelect value="" groups={groups} onChange={(v) => v && setPicked(Object.fromEntries(waiting.map((w) => [w.id, v])))} disabled={busy} className={`${controlClass} !w-52`} />
          </label>
        )}
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr>
                <th className={th}>Date</th>
                <th className={th}>Bill no.</th>
                <th className={th}>Supplier</th>
                <th className={`${th} text-right`}>Bill total</th>
                <th className={`${th} text-right`} title="Without the VAT you claim back">Purchase amount</th>
                {showGroups && <th className={th}>Group</th>}
              </tr>
            </thead>
            <tbody>
              {waiting.map((w) => (
                <tr key={w.id}>
                  <td className={`${td} whitespace-nowrap`}>
                    <D value={w.billDate} />
                  </td>
                  <td className={td}>{w.billNumber}</td>
                  <td className={td}>{nameOf.get(w.vendorId ?? "") ?? w.description ?? "—"}</td>
                  <td className={`${td} text-right tabular-nums`}>{money(w.total)}</td>
                  <td className={`${td} text-right tabular-nums`}>{money(w.amount)}</td>
                  {showGroups && (
                    <td className={td}>
                      <PurchaseGroupSelect value={groupOf(w)} groups={groups} onChange={(v) => setPicked((p) => ({ ...p, [w.id]: v }))} disabled={busy} aria-label={`Group for bill ${w.billNumber}`} className={`${controlClass} !w-44 !py-1`} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {dialog}
    </Modal>
  );
}
