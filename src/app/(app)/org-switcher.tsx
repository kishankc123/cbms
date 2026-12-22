"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Check, ChevronDown, Search } from "lucide-react";
import { LONG_LIST_OVER, RECENT_ORGS_KEY, parseRecent, switcherList, withOpened } from "@/lib/recent-orgs";
import { switchOrganization } from "../select-organization/actions";

type Org = { tenantId: string; companyName: string; roleLabel: string };

function readRecent(): string[] {
  try {
    return parseRecent(window.localStorage.getItem(RECENT_ORGS_KEY));
  } catch {
    return []; // this browser does not allow it
  }
}

export function OrgSwitcher({ orgs, activeId }: { orgs: Org[]; activeId: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState("");
  const [recentIds, setRecentIds] = useState<string[]>([]);
  // The row the arrow keys are on.
  const [at, setAt] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const active = orgs.find((o) => o.tenantId === activeId);

  const long = orgs.length > LONG_LIST_OVER;
  const { recent, others } = switcherList(orgs, recentIds, search);
  const rows = [...recent, ...others];
  // A role is worth showing only when it tells the companies apart.
  const showRole = new Set(orgs.map((o) => o.roleLabel)).size > 1;

  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(RECENT_ORGS_KEY, JSON.stringify(withOpened(readRecent(), activeId)));
    } catch {
      // Not remembered; the switcher still works.
    }
  }, [activeId]);

  // A short list has no search box, so the list itself takes the keys.
  useEffect(() => {
    if (open && !long) list.current?.focus();
  }, [open, long]);

  // Keeps the row the keys are on in view, and opens a list at the current company.
  useEffect(() => {
    if (open) list.current?.querySelector('[data-at="true"]')?.scrollIntoView({ block: "nearest" });
  }, [open, at, search]);

  function toggle() {
    if (open) return setOpen(false);
    const saved = readRecent();
    const shown = switcherList(orgs, saved, "");
    setRecentIds(saved);
    setSearch("");
    setAt(Math.max([...shown.recent, ...shown.others].findIndex((o) => o.tenantId === activeId), 0));
    setOpen(true);
  }

  function choose(id: string) {
    setOpen(false);
    if (id === activeId) return;
    // The action switches the session server-side and redirects; the full
    // navigation afterwards discards every piece of the old organization's
    // client-side state.
    startTransition(async () => {
      await switchOrganization(id);
    });
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      setOpen(false);
      trigger.current?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setAt(Math.min(Math.max(at + (e.key === "ArrowDown" ? 1 : -1), 0), Math.max(rows.length - 1, 0)));
    } else if (e.key === "Enter" && rows[at]) {
      e.preventDefault();
      choose(rows[at].tenantId);
    }
  }
  const keys = { "aria-controls": "org-list", "aria-activedescendant": rows[at] ? `org-${rows[at].tenantId}` : undefined, onKeyDown };

  const row = (o: Org, i: number) => {
    const current = o.tenantId === activeId;
    return (
      <div
        key={o.tenantId}
        id={`org-${o.tenantId}`}
        role="option"
        aria-selected={current}
        data-at={i === at}
        title={o.companyName}
        onClick={() => choose(o.tenantId)}
        onMouseMove={() => i !== at && setAt(i)}
        className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-ink ${current ? "bg-selected font-medium" : i === at ? "bg-hover" : ""} ${i === at ? "ring-1 ring-inset ring-line-strong" : ""}`}
      >
        <span aria-hidden className={`flex h-5 w-5 shrink-0 items-center justify-center rounded text-[10px] font-semibold ${current ? "bg-accent text-[var(--on-accent)]" : "bg-surface-2 text-ink-2"}`}>
          {o.companyName.slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1 truncate">{o.companyName}</span>
        {showRole && <span className="max-w-20 shrink-0 truncate text-xs font-normal text-ink-2">{o.roleLabel}</span>}
        {current && <Check size={14} aria-hidden className="shrink-0 text-accent-text" />}
      </div>
    );
  };
  const heading = (text: string) => (
    <p role="presentation" className="px-2 pb-0.5 pt-1.5 text-xs text-ink-2">
      {text}
    </p>
  );

  return (
    <div ref={ref} className="relative">
      <button
        ref={trigger}
        type="button"
        onClick={toggle}
        disabled={pending}
        aria-expanded={open}
        aria-haspopup="listbox"
        title={active?.roleLabel}
        className="flex h-8 max-w-[9rem] items-center sm:max-w-[16rem] gap-1.5 rounded-md px-2 text-[13px] font-medium text-ink transition-colors hover:bg-hover disabled:opacity-60"
      >
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-accent text-[10px] font-semibold text-[var(--on-accent)]">{(active?.companyName ?? "O").slice(0, 1).toUpperCase()}</span>
        <span className="truncate">{active?.companyName ?? "Organization"}</span>
        <ChevronDown size={14} className="shrink-0 text-ink-2" />
      </button>

      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 w-72 max-w-[calc(100vw-1rem)] rounded-lg border border-line bg-surface shadow-[var(--shadow-popover)]">
          {long ? (
            <div className="relative border-b border-line p-2">
              <Search size={14} aria-hidden className="pointer-events-none absolute left-4.5 top-1/2 -translate-y-1/2 text-ink-2" />
              <input
                {...keys}
                autoFocus
                role="combobox"
                aria-expanded
                aria-label="Search companies"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setAt(0);
                }}
                placeholder={`Search ${orgs.length} companies`}
                className="h-8 w-full rounded-md border border-line-strong bg-surface pl-8 pr-2.5 text-[13px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>
          ) : (
            <p className="px-3 pt-2 text-xs font-medium text-ink-2">Switch organization</p>
          )}

          <div
            ref={list}
            id="org-list"
            role="listbox"
            aria-label="Companies"
            {...(long ? {} : { ...keys, "aria-controls": undefined, tabIndex: 0 })}
            className="max-h-[min(17rem,calc(100vh-11rem))] overflow-y-auto overscroll-contain p-1 outline-none [scrollbar-width:thin]"
          >
            {recent.length > 0 && heading("Recent")}
            {recent.map(row)}
            {recent.length > 0 && others.length > 0 && heading("Other companies")}
            {others.map((o, i) => row(o, recent.length + i))}
            {rows.length === 0 && <p className="px-2 py-3 text-center text-[13px] text-ink-2">No company matches your search.</p>}
          </div>

          <div className="border-t border-line p-1">
            <Link href="/create-organization" className="block rounded-md px-2 py-1.5 text-[13px] text-[var(--accent-text)] hover:bg-hover">
              + Create new organization
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
