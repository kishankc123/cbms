"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useProblem } from "@/components/problem-dialog";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import type { ProjectsSwitchSummary } from "@/lib/projects/switch";
import { getProjectsSwitchSummary, updateProjectAccounting } from "../actions";
import { settingsCard } from "../ui";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// "Project accounting", one switch for the whole organization. Off for everyone until an Owner or Administrator turns it on. Turning it off hides
// projects but keeps everything: entries already assigned keep their project.
export function ProjectAccountingSetting({ enabled, canChange }: { enabled: boolean; canChange: boolean }) {
  const router = useRouter();
  const ask = useConfirm();
  const toast = useToast();
  const { report, dialog } = useProblem();
  const [value, setValue] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState<ProjectsSwitchSummary | null>(null);

  async function save(next: boolean) {
    setBusy(true);
    try {
      await updateProjectAccounting({ enabled: next });
      setValue(next);
      setLeaving(null);
      toast.success(next ? "Projects are on" : "Projects are off");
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
      if (await ask("Turn on projects? Entries you save from now on can be assigned to a project. Entries already in your books are not changed. You can switch it off again at any time.", { confirmLabel: "Turn on" })) await save(true);
      return;
    }
    setBusy(true);
    try {
      setLeaving(await getProjectsSwitchSummary());
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not check the projects", null);
    } finally {
      setBusy(false);
    }
  }

  const option = (next: boolean, title: string, text: string) => (
    <label className={`flex items-start gap-3 rounded border p-3 text-sm ${value === next ? "border-[var(--color-primary)] bg-[var(--surface-muted-bg)]" : "border-[var(--card-border)]"} ${canChange ? "cursor-pointer" : "opacity-70"}`}>
      <input type="radio" name="projectAccounting" checked={leaving ? !next : value === next} disabled={!canChange || busy} onChange={() => choose(next)} className="mt-1" />
      <span>
        <span className="block font-medium text-[var(--text-primary)]">{title}</span>
        <span className="mt-0.5 block text-xs text-[var(--text-secondary)]">{text}</span>
      </span>
    </label>
  );

  return (
    <div className={`${settingsCard} !max-w-2xl`}>
      <p className="text-sm text-[var(--text-secondary)]">For businesses that run jobs or projects and want to see the costs and revenue of each. Only an Owner or Administrator can change this.</p>
      <div className="space-y-2">
        {option(false, "Do not use projects", "The default. Nothing about projects appears anywhere.")}
        {option(true, "Track costs and revenue by project", "Adds a Projects menu and an optional Project field on expenses, purchases, sales and journal entries. The books and your reports stay as they are.")}
      </div>

      {leaving && (
        <section className="space-y-3 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] p-3 text-sm text-[var(--warning-text)]">
          <p className="font-medium">Before you turn projects off</p>
          <ul className="list-disc space-y-1 pl-5 text-xs">
            <li>
              {count(leaving.active, "project is", "projects are")} active and {leaving.closed} {leaving.closed === 1 ? "is" : "are"} closed.
            </li>
            <li>{count(leaving.taggedEntries, "entry is", "entries are")} assigned to projects.</li>
            <li>They keep their project and are counted again if you turn projects on again. An entry assigned to a project keeps it when edited.</li>
            <li>New entries will not ask for a project.</li>
          </ul>
          <div className="flex gap-2">
            <Button variant="primary" loading={busy} onClick={() => void save(false)}>
              Turn off projects
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setLeaving(null)}>
              Cancel
            </Button>
          </div>
        </section>
      )}
      {dialog}
    </div>
  );
}
