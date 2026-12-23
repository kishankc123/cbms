"use client";

import { NAV_ICONS } from "@/components/shell/icons";
import { dashboardTabs, firstPage, visibleNav } from "@/lib/navigation";
import { hasPermission, type Permissions } from "@/lib/permissions";

/** The side menu as someone with these ticks will see it, kept up to date as they change. It is the same menu the app builds, so it can't disagree. */
export function MenuPreview({ role, permissions, menu }: { role: "owner" | "staff"; permissions: Permissions; menu: { trackInventory: boolean; projectsOn: boolean } }) {
  const items = visibleNav({ role, permissions }, menu);
  const tabs = dashboardTabs({ role, permissions });
  const tabLabels = [...tabs.map((t) => t.label), ...(hasPermission(role, permissions, "compliance", "view") ? ["Compliance"] : [])];
  const start = firstPage(items);
  const startLabel = start ? items.flatMap((i) => i.children ?? [i]).find((i) => i.href === start)?.label : null;
  return (
    <aside className="rounded-lg border border-line bg-surface p-3 xl:sticky xl:top-16" aria-live="polite">
      <h2 className="mb-2 text-[13px] font-medium text-ink">This person&apos;s menu</h2>
      {items.length === 0 ? (
        <p className="text-xs text-ink-2">Nothing yet. Tick View on a module to see it here.</p>
      ) : (
        <ul className="max-h-[65vh] space-y-1 overflow-y-auto">
          {items.map((item) => {
            const Icon = NAV_ICONS[item.icon] ?? NAV_ICONS.dashboard;
            return (
              <li key={item.href}>
                <p className="flex items-center gap-2 text-[13px] text-ink">
                  <Icon size={14} strokeWidth={1.75} className="shrink-0 text-ink-2" />
                  {item.label}
                </p>
                {item.href === "/dashboard" && <p className="ml-[22px] text-xs leading-5 text-ink-2">Tabs: {tabLabels.join(", ")}</p>}
                {item.children && (
                  <ul className="ml-[22px] text-xs leading-5 text-ink-2">
                    {item.children.map((c) => (
                      <li key={c.href}>{c.label}</li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {tabs.length > 0 && tabs[0].href !== "/dashboard" && <p className="mt-2 border-t border-line pt-2 text-xs text-ink-2">Without the Overview, they start on the {tabs[0].label} tab after signing in.</p>}
      {items.length > 0 && items[0].href !== "/dashboard" && startLabel && <p className="mt-2 border-t border-line pt-2 text-xs text-ink-2">Without the Dashboard, they start on {startLabel} after signing in.</p>}
    </aside>
  );
}
