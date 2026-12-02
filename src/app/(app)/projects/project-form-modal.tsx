"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { AmountInput } from "@/components/ui/amount-input";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { DatePicker } from "@/components/calendar/date-picker";
import { useProblem, type FieldRules } from "@/components/problem-dialog";
import { projectInputProblem } from "@/lib/projects/rules";
import { saveProject, type ProjectFormOptions } from "./actions";

export type ProjectFormInitial = {
  name: string;
  code: string;
  customerId: string;
  description: string;
  startDate: string;
  endDate: string;
  contractValue: string;
  budgets: { accountId: string; amount: string }[];
};

export const EMPTY_PROJECT: ProjectFormInitial = { name: "", code: "", customerId: "", description: "", startDate: "", endDate: "", contractValue: "", budgets: [] };

// Which field a message from the server is about, so the cursor can be put there after the message is read.
const FIELD_RULES: FieldRules = [
  [/code/i, '[name="code"]'],
  [/name/i, '[name="name"]'],
];

let rowKey = 0;

/** Creates a project, or edits one. Closes itself when saved and tells the page which project it was. */
export function ProjectFormModal({ title, projectId, initial, options, onClose, onSaved }: { title: string; projectId: string | null; initial: ProjectFormInitial; options: ProjectFormOptions; onClose: () => void; onSaved: (id: string) => void }) {
  const [form, setForm] = useState(initial);
  const [rows, setRows] = useState(() => initial.budgets.map((b) => ({ ...b, key: ++rowKey })));
  const [saving, setSaving] = useState(false);
  const { report, reportError, dialog } = useProblem();
  const set = <K extends keyof ProjectFormInitial>(key: K, value: ProjectFormInitial[K]) => setForm((f) => ({ ...f, [key]: value }));
  const chosen = new Set(rows.map((r) => r.accountId));

  async function submit() {
    // Empty budget lines are simply left out.
    const budgets = rows.filter((r) => r.accountId || r.amount).map((r) => ({ accountId: r.accountId, amount: Number(r.amount) }));
    const input = {
      name: form.name,
      code: form.code,
      customerId: form.customerId || null,
      description: form.description,
      startDate: form.startDate,
      endDate: form.endDate || null,
      contractValue: form.contractValue.trim() === "" ? null : Number(form.contractValue),
      budgets,
    };
    const problem = projectInputProblem(input);
    if (problem) return report(problem, /name/i.test(problem) ? '[name="name"]' : null);
    setSaving(true);
    try {
      const { id } = await saveProject(projectId, input);
      onSaved(id);
    } catch (e) {
      reportError(e, FIELD_RULES, '[name="name"]');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={title}
      size="lg"
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={submit}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Project name" required className="sm:col-span-2">
          <Input name="name" autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Kapan Road Renovation" maxLength={120} />
        </Field>
        <Field label="Code" hint="A short reference for the project. Optional.">
          <Input name="code" value={form.code} onChange={(e) => set("code", e.target.value)} placeholder="KRR-01" maxLength={30} />
        </Field>
        <Field label="Customer" hint="Who the project is for. Optional.">
          <Select value={form.customerId} onChange={(e) => set("customerId", e.target.value)}>
            <option value="">No customer</option>
            {options.customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Start date" required>
          <DatePicker value={form.startDate} onChange={(v) => set("startDate", v)} max={form.endDate || undefined} />
        </Field>
        <Field label="End date" hint="Leave blank if the project has no end date yet.">
          <DatePicker value={form.endDate} onChange={(v) => set("endDate", v)} min={form.startDate || undefined} />
        </Field>
        <Field label="Contract value" hint="What the customer is expected to pay in all, without VAT. Optional.">
          <AmountInput value={form.contractValue} onChange={(e) => set("contractValue", e.target.value)} placeholder="0.00" />
        </Field>
        <Field label="Description" className="sm:col-span-2">
          <Textarea rows={2} value={form.description} onChange={(e) => set("description", e.target.value)} />
        </Field>
      </div>

      <div className="mt-5">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-ink-2">Cost budget by account</h3>
          <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => setRows((r) => [...r, { key: ++rowKey, accountId: "", amount: "" }])}>
            Add a line
          </Button>
        </div>
        {rows.length === 0 ? (
          <p className="text-xs text-ink-2">Optional. Add the expense accounts you expect to spend on, with an amount for each, to see the budget used on the project page.</p>
        ) : (
          <ul className="space-y-2">
            {rows.map((r) => (
              <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_9rem_2rem] items-center gap-2">
                <Select aria-label="Expense account" value={r.accountId} onChange={(e) => setRows((all) => all.map((x) => (x.key === r.key ? { ...x, accountId: e.target.value } : x)))}>
                  <option value="">Choose an account</option>
                  {options.accounts.map((a) => (
                    <option key={a.id} value={a.id} disabled={chosen.has(a.id) && a.id !== r.accountId}>
                      {a.code} {a.name}
                    </option>
                  ))}
                </Select>
                <AmountInput aria-label="Budget amount" value={r.amount} onChange={(e) => setRows((all) => all.map((x) => (x.key === r.key ? { ...x, amount: e.target.value } : x)))} placeholder="0.00" />
                <button type="button" aria-label="Remove this line" onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))} className="flex h-8 w-8 items-center justify-center rounded-md text-ink-2 hover:bg-hover hover:text-ink">
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {dialog}
    </Modal>
  );
}
