"use client";

import type { ReactNode } from "react";
import type { ListFrame } from "@/lib/list-scope";
import { DataTable } from "./data-table";
import { MonthStrip } from "./month-strip";
import { Pager } from "./pager";

/** A list shown a page at a time: the months on top, the table, and the bar with the page numbers, which stays in view. */
export function PagedList({
  list,
  size,
  month,
  allYears,
  navigating,
  one,
  many,
  onChange,
  empty,
  children,
}: {
  list: ListFrame;
  size: number;
  /** The month picked, marked at once while its rows are on the way. */
  month: string;
  /** Every fiscal year is being shown. */
  allYears: boolean;
  navigating: boolean;
  one: string;
  many: string;
  onChange: (change: { month?: string; page?: number; size?: number }) => void;
  /** Shown when nothing matches. */
  empty: ReactNode;
  /** The table's head and body. */
  children: ReactNode;
}) {
  const picked = list.months.find((m) => m.key === list.month);
  return (
    <div className="rounded-lg border border-line">
      {list.year.count > 0 && <MonthStrip allLabel={allYears ? "All years" : "All year"} all={list.year} months={list.months} value={month} onChange={(key) => onChange({ month: key })} />}
      <div aria-busy={navigating} className={navigating ? "opacity-60 transition-opacity delay-150" : ""}>
        {/* A new page starts at its top, not where the last one was scrolled to. */}
        <DataTable key={`${list.month}:${list.page}:${size}`} stickyHeader>
          {children}
        </DataTable>
        {list.matching === 0 && empty}
      </div>
      {list.matching > 0 && (
        <div className="sticky bottom-0 z-10 rounded-b-lg border-t border-line bg-surface">
          <Pager page={list.page} size={size} total={list.matching} one={one} many={many} suffix={picked ? `in ${picked.label}` : ""} onPage={(page) => onChange({ page })} onSize={(next) => onChange({ size: next })} />
        </div>
      )}
    </div>
  );
}
