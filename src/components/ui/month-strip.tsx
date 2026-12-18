import { shortAmount, type MonthTotal } from "@/lib/month-totals";

// The months of a list across its top, newest first, each with its number of records and total. "All" comes first. A long year
// scrolls sideways.

export function MonthStrip({ allLabel, all, months, value, onChange }: { allLabel: string; all: { count: number; total: number }; months: MonthTotal[]; /** The key of the month picked, or "" for all. */ value: string; onChange: (key: string) => void }) {
  return (
    <div role="group" aria-label="Month" className="flex overflow-x-auto border-b border-line">
      {[{ key: "", label: allLabel, ...all }, ...months].map((m) => {
        const on = m.key === value;
        return (
          <button
            key={m.key || "all"}
            type="button"
            aria-pressed={on}
            title={m.total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            onClick={() => onChange(m.key)}
            className={`min-w-28 shrink-0 border-b-2 px-3 py-1.5 text-left transition-colors ${on ? "border-accent bg-selected" : "border-transparent hover:bg-hover"}`}
          >
            <span className={`block whitespace-nowrap text-[13px] ${on ? "font-medium text-ink" : "text-ink"}`}>{m.label}</span>
            <span className="block whitespace-nowrap text-[11px] text-ink-2 tnum">
              {m.count.toLocaleString()} · {shortAmount(m.total)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
