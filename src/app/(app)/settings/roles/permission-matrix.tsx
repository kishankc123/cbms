"use client";

import { Fragment, useState } from "react";
import { ChevronRight } from "lucide-react";
import { StatusPill } from "@/components/ui/status-pill";
import { ACTION_LABEL, PERMISSION_ACTIONS, permissionSections, sectionAccess, ticksOf, withTicks, type PermissionAction, type PermissionModule, type PermissionSection, type Permissions, type Tick } from "@/lib/permissions";

const LEVEL_TONE = { none: "neutral", limited: "action", full: "success" } as const;

const ticksIn = (screens: PermissionModule[], action?: PermissionAction): Tick[] =>
  screens.flatMap((m) => (action ? m.actions.filter((a) => a === action) : ticksOf(m)).map((a) => ({ module: m.key, action: a })));

/** A tick standing for several: full when all are on, a dash when only some are. */
function GroupTick({ ticks, permissions, onSet, readOnly, label, title }: { ticks: Tick[]; permissions: Permissions; onSet: (ticks: Tick[], on: boolean) => void; readOnly: boolean; label: string; title?: string }) {
  const on = ticks.filter((t) => permissions[t.module]?.[t.action]).length;
  const all = ticks.length > 0 && on === ticks.length;
  return (
    <input
      type="checkbox"
      className="align-middle"
      disabled={readOnly}
      checked={all}
      ref={(el) => {
        if (el) el.indeterminate = on > 0 && !all;
      }}
      onChange={() => onSet(ticks, !all)}
      aria-label={label}
      title={title}
    />
  );
}

/**
 * What a role can do: a row for each module, and for Suppliers, Expenses and Reports the screens inside it. A tick on the module's own row stands for
 * everything inside, so a whole module is still one tick.
 */
export function PermissionMatrix({ permissions, onChange, hidden, readOnly }: { permissions: Permissions; onChange: (next: (prev: Permissions) => Permissions) => void; hidden: string[]; readOnly: boolean }) {
  const sections = permissionSections(hidden);
  const opens = (s: PermissionSection) => s.screens.length > 1;
  // A module with only part of it allowed starts open, so what is left out is visible at once.
  const [open, setOpen] = useState<Set<string>>(() => new Set(sections.filter((s) => opens(s) && sectionAccess(s, permissions).level === "limited").map((s) => s.key)));
  const set = (ticks: Tick[], on: boolean) => onChange((prev) => withTicks(prev, ticks, on));
  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const tick = { permissions, onSet: set, readOnly };
  const everything = sections.flatMap((s) => s.screens);

  const cells = (screens: PermissionModule[], name: string) =>
    PERMISSION_ACTIONS.map((a) => {
      const ticks = ticksIn(screens, a);
      const help = screens.length === 1 ? screens[0].help?.[a] : undefined;
      return (
        <td key={a} className="px-2 py-2 text-center">
          {ticks.length > 0 ? <GroupTick {...tick} ticks={ticks} label={`${name}: ${ACTION_LABEL[a]}`} title={help ?? ACTION_LABEL[a]} /> : <span className="text-ink-3 opacity-50">—</span>}
        </td>
      );
    });

  const extras = (m: PermissionModule) =>
    (m.extras ?? []).map((e) => (
      <label key={e.key} className="mt-1.5 flex w-fit cursor-pointer items-center gap-1.5 text-xs text-ink" title={e.help}>
        <GroupTick {...tick} ticks={[{ module: m.key, action: e.key }]} label={`${m.label}: ${e.label}`} title={e.help} />
        {e.label}
      </label>
    ));

  return (
    <section data-field="matrix" className="overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-ink-2 [&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-line [&_th]:bg-app">
          <tr>
            <th className="px-2.5 py-1.5 font-medium">Module</th>
            <th className="px-2 py-2 font-medium">Access</th>
            {PERMISSION_ACTIONS.map((a) => (
              <th key={a} className="px-2 py-2 text-center font-medium">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <GroupTick {...tick} ticks={ticksIn(everything, a)} label={`Every module: ${ACTION_LABEL[a]}`} />
                  {ACTION_LABEL[a]}
                </label>
              </th>
            ))}
            <th className="px-2 py-2 text-center font-medium">All</th>
          </tr>
        </thead>
        <tbody>
          {sections.map((s) => {
            const access = sectionAccess(s, permissions);
            const isOpen = opens(s) && open.has(s.key);
            return (
              <Fragment key={s.key}>
                <tr className="border-b border-line transition-colors hover:bg-hover">
                  <td className="px-2.5 py-1.5">
                    <div className="flex items-start gap-1.5">
                      {opens(s) ? (
                        <button type="button" onClick={() => toggle(s.key)} aria-expanded={isOpen} className="flex items-start gap-1.5 text-left">
                          <ChevronRight size={14} className={`mt-[3px] shrink-0 text-ink-2 transition-transform ${isOpen ? "rotate-90" : ""}`} />
                          <span>
                            <span className="block font-medium text-ink">{s.label}</span>
                            <span className="block text-xs text-ink-2">{s.description}</span>
                          </span>
                        </button>
                      ) : (
                        <div className="pl-5">
                          <p className="font-medium text-ink">{s.label}</p>
                          <p className="text-xs text-ink-2">{s.description}</p>
                          {extras(s.screens[0])}
                        </div>
                      )}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-2 py-2">
                    <StatusPill tone={LEVEL_TONE[access.level]}>{access.label}</StatusPill>
                  </td>
                  {cells(s.screens, s.label)}
                  <td className="px-2 py-2 text-center">
                    <GroupTick {...tick} ticks={ticksIn(s.screens)} label={`${s.label}: everything`} title="Everything in this module" />
                  </td>
                </tr>
                {isOpen && (s.screens[0].group ? <ReportRows section={s} {...tick} /> : s.screens.map((m) => (
                  <tr key={m.key} className="border-b border-line bg-surface-2">
                    <td className="py-1.5 pl-10 pr-2.5" colSpan={2}>
                      <p className="text-ink">{m.label}</p>
                      <p className="text-xs text-ink-2">{m.description}</p>
                      {extras(m)}
                    </td>
                    {cells([m], m.label)}
                    <td className="px-2 py-2 text-center">
                      <GroupTick {...tick} ticks={ticksIn([m])} label={`${m.label}: everything`} />
                    </td>
                  </tr>
                )))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** The reports, a row for each kind: tick the kind for all of its reports, or just the ones wanted. */
function ReportRows({ section, ...tick }: { section: PermissionSection; permissions: Permissions; onSet: (ticks: Tick[], on: boolean) => void; readOnly: boolean }) {
  const groups = [...new Set(section.screens.map((m) => m.group ?? ""))];
  return groups.map((g) => {
    const reports = section.screens.filter((m) => m.group === g);
    const ticked = reports.some((m) => tick.permissions[m.key]?.view);
    // A report that also needs something from another module (salary reports need "See salary amounts") is no use without it: say so.
    const missing = ticked ? reports.map((m) => m.alsoNeeds).find((n) => n && !tick.permissions[n.module]?.[n.action]) : undefined;
    return (
      <tr key={g} className="border-b border-line bg-surface-2">
        <td className="py-2 pl-10 pr-2.5 align-top" colSpan={2}>
          <label className="flex w-fit cursor-pointer items-center gap-1.5 text-ink">
            <GroupTick {...tick} ticks={ticksIn(reports)} label={`${g} reports: all`} />
            {g}
          </label>
        </td>
        <td className="px-2 py-2" colSpan={PERMISSION_ACTIONS.length + 1}>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {reports.map((m) => (
              <label key={m.key} className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-[13px] text-ink">
                <GroupTick {...tick} ticks={ticksIn([m])} label={`Report: ${m.label}`} />
                {m.label}
              </label>
            ))}
          </div>
          {missing && <p className="mt-1.5 text-xs text-[var(--warning-text)]">These open only with &quot;{missing.label}&quot; ticked too.</p>}
        </td>
      </tr>
    );
  });
}
