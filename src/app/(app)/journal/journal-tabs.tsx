"use client";

import { useState } from "react";
import { Tabs } from "@/components/ui/tabs";
import { EntriesList } from "./entries-list";
import { JournalEntryForm } from "./journal-entry-form";
import type { JournalRow } from "@/lib/ledger/journal-list";

type Account = { id: string; code: string; name: string; category?: string; group: string | null };

/** Journal Entries as two screens to switch between: the entries already made, and a new one. */
export function JournalTabs({ allAccounts, activeAccounts, nextVoucher, period, canCreate, canEdit, canReverse }: { allAccounts: Account[]; activeAccounts: Account[]; nextVoucher: string; period: { from: string; to: string; label: string }; canCreate: boolean; canEdit: boolean; canReverse: boolean }) {
  const [tab, setTab] = useState("entries");
  const [posted, setPosted] = useState<{ id: string; date: string } | null>(null);

  const [editing, setEditing] = useState<JournalRow | null>(null);
  const show = (next: string) => {
    if (next !== "edit") setEditing(null);
    setTab(next);
  };

  return (
    <div className="space-y-4">
      <Tabs items={[{ id: "entries", label: "Entries" }, ...(canCreate ? [{ id: "new", label: "New entry" }] : []), ...(editing ? [{ id: "edit", label: `Edit ${editing.voucher}` }] : [])]} value={tab} onChange={show} />
      {tab === "entries" && <EntriesList accounts={allAccounts} period={period} opened={posted} canReverse={canReverse} onEdit={canEdit ? (entry) => (setEditing(entry), setTab("edit")) : undefined} />}
      {tab === "edit" && editing && (
        <JournalEntryForm
          key={editing.id}
          // An account retired since stays shown on the line that has it.
          accounts={allAccounts.filter((a) => activeAccounts.some((x) => x.id === a.id) || editing.lines.some((l) => l.accountId === a.id))}
          nextVoucher={nextVoucher}
          editing={editing}
          onCancel={() => show("entries")}
          onPosted={(entry) => {
            setPosted(entry);
            show("entries");
          }}
        />
      )}
      {tab === "new" && canCreate && (
        <JournalEntryForm
          accounts={activeAccounts}
          nextVoucher={nextVoucher}
          onPosted={(entry) => {
            // Back to the list, with the new entry opened.
            setPosted(entry);
            setTab("entries");
          }}
        />
      )}
    </div>
  );
}
