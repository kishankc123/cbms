"use client";

import { useId } from "react";

/**
 * The typed description of a line, used where lines are not linked to stock (Track COGS off). Product names are offered as you type; picking one lets
 * the form fill its price, but the line stays plain text.
 */
export function LineDescription<T extends { id: string; name: string }>({ value, suggestions, onChange, className, lineNumber }: { value: string; suggestions: T[]; onChange: (text: string, match: T | undefined) => void; className?: string; lineNumber: number }) {
  const listId = useId();
  return (
    <>
      <input
        list={listId}
        value={value}
        placeholder="What was it?"
        aria-label={`Line ${lineNumber} description`}
        onChange={(e) => {
          const text = e.target.value;
          const wanted = text.trim().toLowerCase();
          onChange(text, wanted ? suggestions.find((s) => s.name.trim().toLowerCase() === wanted) : undefined);
        }}
        className={className ?? "w-[13.35rem] rounded-md border border-line-strong bg-surface px-2.5 py-[5px] text-[13px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:bg-surface-2 disabled:text-ink-3"}
      />
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option key={s.id} value={s.name} />
        ))}
      </datalist>
    </>
  );
}
