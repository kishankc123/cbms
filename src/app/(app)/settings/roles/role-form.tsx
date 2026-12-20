"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useProblem, type FieldRules } from "@/components/problem-dialog";
import { ConfirmDialog } from "../../sales/confirm-dialog";
import { emptyPermissions, type Permissions } from "@/lib/permissions";
import { removeRole, resetRole, saveRole, type RoleEditor } from "./actions";
import { PermissionMatrix } from "./permission-matrix";
import { MenuPreview } from "./menu-preview";
import { settingsButton, settingsInput, settingsLabel } from "../ui";

const SERVER_RULES: FieldRules = [
  [/role name|already exists|named/i, '[data-field="name"]'],
  [/permission/i, '[data-field="matrix"]'],
];

export function RoleForm({ editor }: { editor: RoleEditor }) {
  const router = useRouter();
  const { report, reportError, dialog } = useProblem();
  const role = editor.role;
  const readOnly = Boolean(role?.fixed);
  const [name, setName] = useState(editor.initial.name);
  const [description, setDescription] = useState(editor.initial.description);
  const [isActive, setIsActive] = useState(role?.isActive ?? true);
  const [perms, setPerms] = useState<Permissions>(editor.initial.permissions);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<"delete" | "reset" | null>(null);

  async function save() {
    setSaving(true);
    try {
      const r = await saveRole(role?.id ?? null, { name, description, permissions: perms, isActive });
      if (!r.ok) return report(r.error, SERVER_RULES.find(([re]) => re.test(r.error))?.[1] ?? null);
      router.push("/settings/roles");
      router.refresh();
    } catch (e) {
      reportError(e, SERVER_RULES);
    } finally {
      setSaving(false);
    }
  }

  async function confirmed() {
    const what = confirm;
    setConfirm(null);
    if (!role || !what) return;
    try {
      const r = what === "delete" ? await removeRole(role.id) : await resetRole(role.id);
      if (!r.ok) return report(r.error);
      if (what === "delete") {
        router.push("/settings/roles");
      }
      router.refresh();
      if (what === "reset" && editor.defaults) setPerms(editor.defaults);
    } catch (e) {
      reportError(e);
    }
  }

  return (
    <div className="space-y-5">
      <section className="grid max-w-3xl grid-cols-1 gap-4 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] p-5 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label className={settingsLabel}>Role name *</label>
          <input data-field="name" className={settingsInput} value={name} onChange={(e) => setName(e.target.value)} disabled={Boolean(role?.isSystem)} placeholder="e.g. Cashier" />
        </div>
        <div>
          <label className={settingsLabel}>ID</label>
          <input className={`${settingsInput} bg-gray-50`} value={role?.code ?? "Assigned when saved"} readOnly tabIndex={-1} />
        </div>
        <div className="sm:col-span-2">
          <label className={settingsLabel}>Description</label>
          <input className={settingsInput} value={description} onChange={(e) => setDescription(e.target.value)} disabled={readOnly} placeholder="What this role is for" />
        </div>
        <div>
          <label className={settingsLabel}>Status</label>
          <select className={settingsInput} value={isActive ? "active" : "inactive"} onChange={(e) => setIsActive(e.target.value === "active")} disabled={Boolean(role?.isSystem)}>
            <option value="active">Active</option>
            <option value="inactive">Inactive (can&apos;t be given to anyone new)</option>
          </select>
        </div>
        {!role && (
          <div className="sm:col-span-3">
            <label className={settingsLabel}>Start from the permissions of</label>
            <select
              className={`${settingsInput} max-w-xs`}
              defaultValue=""
              onChange={(e) => {
                const src = editor.copyOptions.find((o) => o.id === e.target.value);
                setPerms(src ? src.permissions : emptyPermissions());
              }}
            >
              <option value="">Nothing (start empty)</option>
              {editor.copyOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </section>

      {readOnly && <p className="max-w-3xl rounded bg-[var(--surface-muted-bg)] px-3 py-2 text-sm text-[var(--text-secondary)]">{role?.name} always has full access to everything, so there is nothing to adjust.</p>}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_230px]">
        <div className="min-w-0 space-y-2">
          <PermissionMatrix permissions={perms} onChange={setPerms} hidden={editor.hidden} readOnly={readOnly} />
          <p className="text-xs text-ink-2">
            Open Suppliers, Expenses or Reports to choose single screens. Any action needs View. Hover a tick for what it allows. Changes apply to everyone with this role straight away.
          </p>
        </div>
        <MenuPreview role={readOnly ? "owner" : "staff"} permissions={perms} menu={editor.menu} />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {!readOnly && (
          <button type="button" onClick={save} disabled={saving} className={`${settingsButton} disabled:opacity-50`}>
            {saving ? "Saving..." : role ? "Save changes" : "Create role"}
          </button>
        )}
        <Link href="/settings/roles" className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-line-strong bg-surface px-3 py-[5px] text-[13px] font-medium text-ink transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-50">
          {readOnly ? "Back" : "Cancel"}
        </Link>
        {role && editor.defaults && (
          <button type="button" onClick={() => setConfirm("reset")} className="text-sm text-[var(--text-secondary)] hover:underline">
            Reset to default
          </button>
        )}
        {role && !role.isSystem && (
          <button type="button" onClick={() => setConfirm("delete")} className="ml-auto text-sm text-red-600 hover:underline">
            Delete role
          </button>
        )}
        {role && <span className="text-xs text-[var(--text-secondary)]">{role.members} user{role.members === 1 ? "" : "s"} with this role</span>}
      </div>

      {confirm && <ConfirmDialog message={confirm === "delete" ? `Delete the role "${role?.name}"?` : `Put ${role?.name} back to its standard permissions?`} onYes={confirmed} onNo={() => setConfirm(null)} />}
      {dialog}
    </div>
  );
}
