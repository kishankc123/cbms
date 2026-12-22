"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, X } from "lucide-react";
import { optionLabel, searchOptions, searchWords, type SearchOption } from "@/lib/search-options";
import { controlClass } from "./field";

// Classes that place or size the field go on its frame; the rest (border, padding, text) go on the box itself.
const FRAME = /^(?:[a-z]+:)?-?(?:w-|min-w-|max-w-|flex-|grow|shrink|basis-|self-|col-span-|m[trblxy]?-)/;

type Props = {
  value: string;
  options: readonly SearchOption[];
  onChange: (id: string) => void;
  /** Shown in grey while nothing is chosen. */
  placeholder?: string;
  /** What choosing nothing means ("All accounts", "Default: Tax Payable"): shown as a choice of its own. */
  blank?: string;
  /** False where something must always be chosen. */
  clearable?: boolean;
  /** Said in the list when there is nothing in it (still loading, none set up). */
  emptyText?: string;
  onAddNew?: () => void;
  addLabel?: string;
  invalid?: boolean;
  className?: string;
} & Omit<React.ComponentProps<"input">, "value" | "onChange" | "className" | "type" | "placeholder">;

/**
 * A list you type into: any part of a name, code or heading narrows it, the arrow keys move and Enter chooses. What is typed is only a search, so
 * leaving the box without choosing keeps what was there. The list sits above everything else on the page, so windows and tables never cut it off.
 */
export function SearchSelect({ value, options, onChange, placeholder = "Type to search", blank, clearable = true, emptyText = "Nothing to choose from yet.", onAddNew, addLabel = "+ Add new", invalid, className, disabled, ...rest }: Props) {
  const box = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  // null until something is typed: the box then still shows what is chosen, and the whole list is offered.
  const [typed, setTyped] = useState<string | null>(null);
  // The row the arrow keys are on; -1 is none, so Enter cannot choose something nobody pointed at.
  const [pointed, setAt] = useState(-1);
  const [pos, setPos] = useState<{ left: number; width: number; height: number; top?: number; bottom?: number } | null>(null);

  const chosen = options.find((o) => o.id === value);
  const words = searchWords(typed ?? "");
  const rows = useMemo(() => {
    if (!open) return [];
    const found = searchOptions(options, typed ?? "");
    return blank !== undefined && searchWords(typed ?? "").length === 0 ? [{ id: "", name: blank } as SearchOption, ...found] : found;
  }, [open, options, typed, blank]);
  // While searching, the closest match until the arrow keys are used, also when the list arrives after the typing.
  const at = pointed >= 0 ? pointed : words.length > 0 ? rows.findIndex((o) => !o.disabled) : -1;

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = box.current?.getBoundingClientRect();
      if (!r) return;
      // On a phone the keyboard covers part of the page; the list goes in what is left.
      const view = window.visualViewport;
      const bottom = view ? view.offsetTop + view.height : window.innerHeight;
      const below = bottom - r.bottom - 8;
      const above = r.top - (view?.offsetTop ?? 0) - 8;
      const up = below < 220 && above > below;
      const width = Math.min(Math.max(r.width, 300), window.innerWidth - 16);
      const left = Math.max(Math.min(r.left, window.innerWidth - width - 8), 8);
      setPos({ left, width, height: Math.max(Math.min(up ? above : below, 320), 120), ...(up ? { bottom: window.innerHeight - r.top + 2 } : { top: r.bottom + 2 }) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [open]);

  const placed = pos !== null;
  useEffect(() => {
    if (open && placed) list.current?.querySelector('[data-at="true"]')?.scrollIntoView({ block: "nearest" });
  }, [open, placed, at]);

  function show() {
    if (open || disabled) return;
    const all = searchOptions(options, "");
    const i = all.findIndex((o) => o.id === value);
    setAt(value === "" || i < 0 ? -1 : i + (blank !== undefined ? 1 : 0));
    setTyped(null);
    setOpen(true);
    box.current?.select();
  }
  function close() {
    setOpen(false);
    setTyped(null);
  }
  function choose(o: SearchOption) {
    if (o.disabled) return;
    close();
    if (o.id !== value) onChange(o.id);
  }
  function move(step: 1 | -1) {
    let i = at + step;
    while (rows[i]?.disabled) i += step;
    if (rows[i]) setAt(i);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (open) move(e.key === "ArrowDown" ? 1 : -1);
      else show();
    } else if (e.key === "Enter") {
      // Never saves the form around it: Enter opens the list, or chooses from it.
      e.preventDefault();
      if (!open) show();
      else if (rows[at]) choose(rows[at]);
      else close();
    } else if (e.key === "Escape" && open) {
      // Closes the list only, not the window the field is in.
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      close();
    }
  }

  const classes = (className ?? controlClass).split(/\s+/).filter(Boolean);
  const frame = classes.filter((c) => FRAME.test(c));
  const look = classes.filter((c) => !FRAME.test(c));
  const canClear = clearable && value !== "" && !disabled;
  const shownLabel = chosen ? optionLabel(chosen) : "";

  return (
    <span className={`relative inline-block align-middle ${frame.some((c) => /^(?:w-|flex-1)/.test(c)) ? "" : "w-full"} ${frame.join(" ")}`}>
      <input
        title={shownLabel || undefined}
        {...rest}
        ref={box}
        type="text"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={open && rows[at] ? `${listId}-${at}` : undefined}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        value={typed ?? shownLabel}
        placeholder={blank ?? placeholder}
        onClick={show}
        // Reached with Tab, the list opens too.
        onKeyUp={(e) => e.key === "Tab" && show()}
        onChange={(e) => {
          setTyped(e.target.value);
          setOpen(true);
          setAt(-1);
        }}
        onKeyDown={onKeyDown}
        onBlur={close}
        className={`${look.join(" ")} w-full truncate !pr-7 !text-left ${blank !== undefined && !open ? "placeholder:!text-ink" : ""} ${invalid ? "!border-[var(--danger)]" : ""}`}
      />
      {canClear ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label="Clear"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            close();
            onChange("");
          }}
          className="absolute right-1 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-ink-3 hover:bg-hover hover:text-ink [fieldset:disabled_&]:hidden"
        >
          <X size={13} aria-hidden />
        </button>
      ) : (
        <ChevronDown size={13} aria-hidden className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-ink-3" />
      )}

      {open &&
        pos &&
        createPortal(
          <div
            // Keeps the cursor in the box while the list is clicked or scrolled.
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => e.stopPropagation()}
            style={{ position: "fixed", left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.height }}
            className="z-[70] flex flex-col overflow-hidden rounded-lg border border-line bg-surface text-left text-[13px] font-normal text-ink shadow-[var(--shadow-popover)]"
          >
            <div ref={list} id={listId} role="listbox" aria-label={rest["aria-label"] ?? "Choices"} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1 [scrollbar-width:thin]">
              {rows.map((o, i) => {
                const heading = words.length === 0 && o.group && o.group !== rows[i - 1]?.group ? o.group : null;
                return (
                  <div key={`${o.id}-${i}`} role="presentation">
                    {heading && <p className="px-2 pb-0.5 pt-1.5 text-xs text-ink-2">{heading}</p>}
                    <div
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={o.id === value}
                      aria-disabled={o.disabled || undefined}
                      data-at={i === at}
                      title={optionLabel(o)}
                      onClick={() => choose(o)}
                      onMouseMove={() => i !== at && !o.disabled && setAt(i)}
                      className={`flex items-baseline gap-2.5 rounded-md px-2 py-1.5 ${o.disabled ? "cursor-not-allowed text-ink-3" : "cursor-pointer"} ${i === at ? "bg-selected" : ""} ${o.id === value ? "font-medium" : ""}`}
                    >
                      {o.code && <span className="min-w-14 shrink-0 text-xs tabular-nums text-ink-2">{o.code}</span>}
                      <span className="min-w-0 flex-1 truncate">
                        <Marked text={o.name} word={words[0]} />
                      </span>
                      {words.length > 0 && o.group && <span className="max-w-[45%] shrink-0 truncate text-xs font-normal text-ink-2">{o.group}</span>}
                    </div>
                  </div>
                );
              })}
              {rows.length === 0 && <p className="px-2 py-3 text-center text-ink-2">{words.length > 0 ? `Nothing matches “${typed?.trim()}”.` : emptyText}</p>}
            </div>
            {onAddNew && (
              <button
                type="button"
                onClick={() => {
                  close();
                  onAddNew();
                }}
                className="block w-full shrink-0 border-t border-line px-3 py-2 text-left font-medium text-[var(--accent-text)] hover:bg-hover"
              >
                {addLabel}
              </button>
            )}
          </div>,
          document.body
        )}
    </span>
  );
}

/** The name with the part that was typed underlined. */
function Marked({ text, word }: { text: string; word?: string }) {
  const i = word ? text.toLowerCase().indexOf(word) : -1;
  if (!word || i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <span className="font-medium underline underline-offset-2">{text.slice(i, i + word.length)}</span>
      {text.slice(i + word.length)}
    </>
  );
}
