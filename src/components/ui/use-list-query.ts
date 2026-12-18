"use client";

import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { changeListQuery, listParams, type ListQuery, type ListSpec } from "@/lib/list-query";

/** Runs a paged list from the page's address: every choice goes there, and the server answers with the rows. */
export function useListQuery<S extends string, T extends string>(spec: ListSpec<S, T>, query: ListQuery<S, T>) {
  type Q = ListQuery<S, T>;
  const router = useRouter();
  const path = usePathname();
  const [navigating, startNavigation] = useTransition();
  // Shows the new choice at once, while its rows are on the way.
  const [q, setQ] = useOptimistic<Q>(query);
  const [search, setSearch] = useState(query.search);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function show(change: Partial<Q>, replace = false) {
    const next = changeListQuery<Q>(q, change);
    const url = `${path}?${listParams(spec, next)}`;
    startNavigation(() => {
      setQ(next);
      if (replace) router.replace(url, { scroll: false });
      else router.push(url, { scroll: false });
    });
  }
  const showRef = useRef(show);
  useEffect(() => {
    showRef.current = show;
  });
  useEffect(() => {
    // The Back button changes the address under the search box.
    const onBack = () => setSearch(new URLSearchParams(window.location.search).get("q") ?? "");
    window.addEventListener("popstate", onBack);
    return () => {
      window.removeEventListener("popstate", onBack);
      clearTimeout(searchTimer.current);
    };
  }, []);

  return {
    q,
    show,
    navigating,
    search,
    typeSearch(value: string) {
      setSearch(value);
      clearTimeout(searchTimer.current);
      searchTimer.current = setTimeout(() => showRef.current({ search: value.trim() } as Partial<Q>, true), 300);
    },
    filtering: Boolean(q.search || q.from || q.to || q.pickId || q.state),
    clearFilters() {
      clearTimeout(searchTimer.current);
      setSearch("");
      show({ search: "", from: "", to: "", pickId: "", state: "" } as Partial<Q>);
    },
    toggleSort: (sort: S) => show({ sort, dir: q.sort === sort && q.dir === "asc" ? "desc" : "asc" } as Partial<Q>),
    dirOf: (sort: S) => (q.sort === sort ? q.dir : null),
  };
}
