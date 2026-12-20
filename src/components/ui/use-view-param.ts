"use client";

import { useOptimistic, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";

/**
 * A page's tab, kept in its address as ?view=, so the server sends only what that tab needs. The rest of the address (the list's
 * month, page and filters) stays, so the list comes back as it was left.
 */
export function useViewParam<V extends string>(shown: V): [V, (next: V, also?: Record<string, string>) => void] {
  const router = useRouter();
  const path = usePathname();
  const [, startNavigation] = useTransition();
  const [view, setView] = useOptimistic<V>(shown);
  function open(next: V, also?: Record<string, string>) {
    if (next === view && !also) return;
    const params = also ? new URLSearchParams(also) : new URLSearchParams(window.location.search);
    params.set("view", next);
    startNavigation(() => {
      setView(next);
      router.push(`${path}?${params}`, { scroll: false });
    });
  }
  return [view, open];
}

/** The last thing the server sent for a tab, kept while another tab is open and the server sends nothing for this one. */
export function useKept<T>(value: T | null): T | null {
  const [kept, setKept] = useState(value);
  if (value !== null && value !== kept) setKept(value);
  return value ?? kept;
}
