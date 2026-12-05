"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { PageHeader } from "@/components/ui/page-header";
import { Input, Select } from "@/components/ui/field";
import { AmountInput } from "@/components/ui/amount-input";
import { StatusPill } from "@/components/ui/status-pill";
import { DatePicker } from "@/components/calendar/date-picker";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useProblem } from "@/components/problem-dialog";
import { useToast } from "@/components/ui/toast";
import { formatDate, type CalendarSystem } from "@/lib/calendar";
import { formatMoney } from "@/lib/ledger/daybook-export";
import { recordStockForProject, voidStockForProject } from "./actions";

type Project = { id: string; name: string; closed: boolean };
type Item = { id: string; name: string; quantity: number; averageCost: number };
type Doc = { id: string; number: string; date: string; direction: "issue" | "return"; projectId: string; projectName: string; note: string | null; total: number; status: "posted" | "void"; lines: { itemId: string; name: string; quantity: number; cost: number }[] };

const th = "border-b border-line bg-app px-2.5 py-1.5 text-xs font-medium text-ink-2 whitespace-nowrap";
const td = "border-b border-line px-2.5 py-1.5";
let rowKey = 0;

export function StockView({ projects, items, docs, canEdit, today, calendar }: { projects: Project[]; items: Item[]; docs: Doc[]; canEdit: boolean; today: string; calendar: CalendarSystem }) {
  const router = useRouter();
  const ask = useConfirm();
  const toast = useToast();
  const { report, dialog } = useProblem();
  const [open, setOpen] = useState<"issue" | "return" | null>(null);
  const [projectId, setProjectId] = useState("");
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [rows, setRows] = useState<{ key: number; itemId: string; quantity: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const openProjects = projects.filter((p) => !p.closed);

  function start(direction: "issue" | "return") {
    setOpen(direction);
    setProjectId("");
    setDate(today);
    setNote("");
    setRows([{ key: ++rowKey, itemId: "", quantity: "" }]);
  }

  async function save() {
    if (!open) return;
    if (!projectId) return report("Choose the project.", null);
    const lines = rows.filter((r) => r.itemId || r.quantity).map((r) => ({ itemId: r.itemId, quantity: Number(r.quantity) }));
    if (lines.length === 0 || lines.some((l) => !l.itemId || !(l.quantity > 0))) return report("Each line needs an item and a quantity.", null);
    setSaving(true);
    try {
      const r = await recordStockForProject({ projectId, date, direction: open, note, lines });
      toast.success(`${r.number} saved`);
      setOpen(null);
      router.refresh();
    } catch (e) {
      report(e instanceof Error ? e.message : "That didn't work. Try again.", null);
    } finally {
      setSaving(false);
    }
  }

  async function cancel(d: Doc) {
    if (!(await ask(`Cancel ${d.number}? The stock goes back as it was and the cost comes off ${d.projectName}.`, { danger: true, confirmLabel: "Cancel it" }))) return;
    try {
      await voidStockForProject(d.id, `Cancelled ${d.number}`);
      toast.success(`${d.number} cancelled`);
      router.refresh();
    } catch (e) {
      report(e instanceof Error ? e.message : "That didn't work. Try again.", null);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Stock for projects"
        description="Take stock out of the store for a project. It becomes the project's cost at the average cost on the day. Put unused stock back with a return."
        actions={
          canEdit && (
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => start("issue")}>
                Issue to a project
              </Button>
              <Button onClick={() => start("return")}>Return unused stock</Button>
            </div>
          )
        }
      />
      {docs.length === 0 ? (
        <p className="rounded-lg border border-line bg-surface p-4 text-[13px] text-ink-2">No stock has been issued to a project yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="text-left">
                <th className={th}>Number</th>
                <th className={th}>Date</th>
                <th className={th}>Project</th>
                <th className={th}>Items</th>
                <th className={`${th} text-right`}>Cost</th>
                <th className={th}>Status</th>
                {canEdit && <th className={th} />}
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.id} className={d.status === "void" ? "text-ink-3" : ""}>
                  <td className={td}>{d.number}</td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(d.date, calendar, "long")}</td>
                  <td className={td}>{d.projectName}</td>
                  <td className={td}>{d.lines.map((l) => `${l.name} × ${l.quantity}`).join(", ")}</td>
                  <td className={`${td} text-right tabular-nums`}>
                    {d.direction === "return" ? "−" : ""}
                    {formatMoney(d.total)}
                  </td>
                  <td className={td}>{d.status === "void" ? <StatusPill tone="neutral">Cancelled</StatusPill> : <StatusPill tone={d.direction === "issue" ? "action" : "success"}>{d.direction === "issue" ? "Issued" : "Returned"}</StatusPill>}</td>
                  {canEdit && <td className={`${td} text-right`}>{d.status === "posted" && <Button size="sm" variant="ghost" onClick={() => cancel(d)}>Cancel</Button>}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open && (
        <Modal
          title={open === "issue" ? "Issue stock to a project" : "Return unused stock"}
          description={open === "issue" ? "Taken out at the average cost on the date you choose." : "Goes back into the store at the average cost now."}
          size="md"
          onClose={() => setOpen(null)}
          dismissible={!saving}
          footer={
            <>
              <Button variant="ghost" onClick={() => setOpen(null)} disabled={saving}>
                Close
              </Button>
              <Button variant="primary" loading={saving} onClick={save}>
                Save
              </Button>
            </>
          }
        >
          <div className="mb-3 grid grid-cols-2 gap-3">
            <label className="block text-xs font-medium text-ink-2">
              Project
              <Select aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="mt-1">
                <option value="">Choose a project</option>
                {(open === "issue" ? openProjects : projects).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="block text-xs font-medium text-ink-2">
              Date
              <DatePicker value={date} onChange={setDate} className="mt-1 h-8 w-full rounded-md border border-line-strong bg-surface px-2 text-[13px]" />
            </label>
          </div>
          <div className="mb-1.5 flex items-center justify-between">
            <h3 className="text-xs font-medium text-ink-2">Items</h3>
            <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={() => setRows((r) => [...r, { key: ++rowKey, itemId: "", quantity: "" }])}>
              Add an item
            </Button>
          </div>
          <ul className="space-y-2">
            {rows.map((r) => {
              const item = items.find((i) => i.id === r.itemId);
              return (
                <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_6rem_2rem] items-center gap-2">
                  <Select aria-label="Item" value={r.itemId} onChange={(e) => setRows((all) => all.map((x) => (x.key === r.key ? { ...x, itemId: e.target.value } : x)))}>
                    <option value="">Choose an item</option>
                    {items.map((i) => (
                      <option key={i.id} value={i.id} disabled={rows.some((x) => x.itemId === i.id && x.key !== r.key)}>
                        {i.name} ({i.quantity} on hand)
                      </option>
                    ))}
                  </Select>
                  <AmountInput aria-label="Quantity" value={r.quantity} onChange={(e) => setRows((all) => all.map((x) => (x.key === r.key ? { ...x, quantity: e.target.value } : x)))} placeholder="Qty" />
                  <button type="button" aria-label="Remove this line" onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))} className="flex h-8 w-8 items-center justify-center rounded-md text-ink-2 hover:bg-hover hover:text-ink">
                    <Trash2 size={14} />
                  </button>
                  {item && Number(r.quantity) > 0 && <p className="col-span-3 -mt-1 text-xs text-ink-2">About {formatMoney(Math.round(item.averageCost * Number(r.quantity) * 100) / 100)} at the average cost of {formatMoney(item.averageCost)}.</p>}
                </li>
              );
            })}
          </ul>
          <label className="mt-3 block text-xs font-medium text-ink-2">
            Note (optional)
            <Input value={note} onChange={(e) => setNote(e.target.value)} className="mt-1" />
          </label>
        </Modal>
      )}
      {dialog}
    </div>
  );
}
