"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useProblem } from "@/components/problem-dialog";
import { RowMenu } from "@/components/row-menu";
import { StatusPill } from "@/components/ui/status-pill";
import { ConfirmDialog } from "../../sales/confirm-dialog";
import { removeRole, type RolesList } from "./actions";

export function RolesTable({ roles }: { roles: RolesList }) {
  const router = useRouter();
  const { report, reportError, dialog } = useProblem();
  const [deleting, setDeleting] = useState<RolesList[number] | null>(null);

  async function confirmDelete() {
    const role = deleting;
    setDeleting(null);
    if (!role) return;
    try {
      const r = await removeRole(role.id);
      if (!r.ok) return report(r.error);
      router.refresh();
    } catch (e) {
      reportError(e);
    }
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
          <tr>
            <th className="px-2.5 py-1.5 font-medium">ID</th>
            <th className="px-2.5 py-1.5 font-medium">Role</th>
            <th className="px-2.5 py-1.5 font-medium">Description</th>
            <th className="px-2.5 py-1.5 font-medium">Access</th>
            <th className="px-2.5 py-1.5 text-right font-medium">Users</th>
            <th className="px-2.5 py-1.5 font-medium">Status</th>
            <th className="w-10" />
          </tr>
        </thead>
        <tbody>
          {roles.map((r) => (
            <tr key={r.id} className="border-b border-line transition-colors hover:bg-hover">
              <td className="px-2.5 py-1.5 text-[var(--text-secondary)]">{r.code}</td>
              <td className="px-2.5 py-1.5 font-medium">
                <Link href={`/settings/roles/${r.id}`} className="text-[var(--accent-text)] hover:underline">
                  {r.name}
                </Link>{" "}
                {r.isSystem && <span className="ml-1 rounded-full border border-[var(--card-border)] px-2 py-0.5 text-xs font-normal text-[var(--text-secondary)]">System</span>}
              </td>
              <td className="max-w-xs px-2.5 py-1.5 text-[var(--text-secondary)]">{r.description || "—"}</td>
              <td className="px-2.5 py-1.5">{r.access}</td>
              <td className="px-2.5 py-1.5 text-right tabular-nums">{r.members}</td>
              <td className="px-2.5 py-1.5">
                <StatusPill tone={r.isActive ? "success" : "pending"}>{r.isActive ? "Active" : "Inactive"}</StatusPill>
              </td>
              <td className="px-2 text-right">
                <RowMenu
                  label={`Actions for ${r.name}`}
                  items={[
                    { label: r.fixed ? "View" : "Edit", onClick: () => router.push(`/settings/roles/${r.id}`) },
                    { label: "Duplicate", onClick: () => router.push(`/settings/roles/new?copy=${r.id}`) },
                    { label: "Delete", danger: true, hidden: r.isSystem, onClick: () => setDeleting(r) },
                  ]}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {deleting && <ConfirmDialog message={`Delete the role "${deleting.name}"?`} onYes={confirmDelete} onNo={() => setDeleting(null)} />}
      {dialog}
    </div>
  );
}
