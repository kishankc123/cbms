"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { PAGE_SIZES, PAGE_SIZE_COOKIE, pageCount, pageNumbers } from "@/lib/paging";

// The bar under a list that is shown a page at a time: which rows these are, the page numbers, and at the far right how many
// rows to a page. The number of rows picked is remembered in this browser for every list that uses it.

const CELL = "flex h-7 min-w-7 items-center justify-center rounded-md px-1.5 text-xs tnum transition-colors";

export function Pager({ page, size, total, one, many, suffix = "", sizes = PAGE_SIZES, remember = true, onPage, onSize }: { page: number; size: number; total: number; /** "invoice" / "invoices" */ one: string; many: string; /** Said after the count: "in Mangsir". */ suffix?: string; /** The numbers of rows on offer. */ sizes?: readonly number[]; /** Off for a screen that keeps its own number of rows. */ remember?: boolean; onPage: (page: number) => void; onSize: (size: number) => void }) {
  if (total === 0) return null;
  const pages = pageCount(total, size);
  const first = (page - 1) * size + 1;
  const last = Math.min(page * size, total);
  const arrow = (to: number, label: string, Icon: typeof ChevronLeft) => (
    <button type="button" aria-label={label} disabled={to < 1 || to > pages} onClick={() => onPage(to)} className={`${CELL} text-ink hover:bg-hover disabled:pointer-events-none disabled:text-ink-3 disabled:opacity-50`}>
      <Icon size={14} aria-hidden />
    </button>
  );

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-1.5 text-xs text-ink-2">
      <span className="tnum">
        <span className="font-medium text-ink">
          {first.toLocaleString()}–{last.toLocaleString()}
        </span>{" "}
        of {total.toLocaleString()} {total === 1 ? one : many}
        {suffix && ` ${suffix}`}
      </span>
      {pages > 1 && (
        <nav aria-label="Pages" className="ml-auto flex items-center gap-0.5">
          {arrow(page - 1, "Previous page", ChevronLeft)}
          {pageNumbers(page, pages).map((n, i) =>
            n === "gap" ? (
              <span key={`gap${i}`} className="px-1">
                …
              </span>
            ) : (
              <button key={n} type="button" aria-label={`Page ${n}`} aria-current={n === page ? "page" : undefined} onClick={() => onPage(n)} className={`${CELL} ${n === page ? "bg-accent font-medium text-[var(--on-accent)]" : "text-ink hover:bg-hover"}`}>
                {n}
              </button>
            )
          )}
          {arrow(page + 1, "Next page", ChevronRight)}
        </nav>
      )}
      <label className={`flex items-center gap-1.5 ${pages > 1 ? "border-l border-line-strong pl-3" : "ml-auto"}`}>
        Rows
        <select
          value={size}
          onChange={(e) => {
            if (remember) document.cookie = `${PAGE_SIZE_COOKIE}=${e.target.value}; path=/; max-age=31536000; samesite=lax`;
            onSize(Number(e.target.value));
          }}
          className="h-7 rounded-md border border-line-strong bg-surface px-1.5 text-xs text-ink focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
        >
          {sizes.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
