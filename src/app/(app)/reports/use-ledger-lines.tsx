"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useProblem } from "@/components/problem-dialog";
import { LEDGER_PAGE } from "@/lib/ledger/ledger-page-size";
import { getLedgerLines, type LedgerQuery } from "./ledger-actions";

export type LedgerPage<L> = { lines: L[]; count: number; totalDebit: number; totalCredit: number; closingBalance: number; reversedPairs: number };

/**
 * The lines of a ledger as they are shown: the first page comes with the report, the rest when asked for. Reversed (voided or edited) entries are hidden unless
 * asked for, and the balance is then worked out without them. `first` is the first page without them; null when no account is picked.
 */
export function useLedgerLines<L extends { entryId: string }>(first: LedgerPage<L> | null, query: LedgerQuery) {
  const { report, dialog } = useProblem();
  const [showReversed, setShowReversed] = useState(false);
  const [loaded, setLoaded] = useState<{ first: LedgerPage<L> | null; showReversed: boolean; page: LedgerPage<L> } | null>(null);
  const [busy, setBusy] = useState<"more" | "export" | null>(null);
  const asked = useRef(0);

  // What was loaded counts only for the report it was loaded for.
  const current = loaded && loaded.first === first && loaded.showReversed === showReversed ? loaded.page : null;
  const page = current ?? first;
  const waiting = showReversed && first !== null && current === null;

  async function fetchPage(offset: number) {
    const mine = ++asked.current;
    const next = (await getLedgerLines(query, { showReversed, offset })) as unknown as LedgerPage<L>;
    return mine === asked.current ? next : null; // something newer was asked for since
  }

  useEffect(() => {
    if (!waiting) return;
    fetchPage(0)
      .then((next) => next && setLoaded({ first, showReversed, page: next }))
      .catch((e) => {
        setShowReversed(false);
        report(e instanceof Error ? e.message : "Could not load the entries", null);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, first]);

  async function showMore() {
    if (!page) return;
    setBusy("more");
    try {
      let next = await fetchPage(page.lines.length);
      if (!next) return;
      let before = page.lines;
      // Something was posted or voided in this period meanwhile: the pages no longer fit together, so start again from the top.
      if (next.count !== page.count || next.closingBalance !== page.closingBalance) {
        next = await fetchPage(0);
        if (!next) return;
        before = [];
      }
      setLoaded({ first, showReversed, page: { ...next, lines: [...before, ...next.lines] } });
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not load the entries", null);
    } finally {
      setBusy(null);
    }
  }

  /** Every line of the period, for an export: the ones on screen when they are all there. */
  async function allLines(): Promise<L[] | null> {
    if (!page) return null;
    if (!waiting && page.lines.length >= page.count) return page.lines;
    setBusy("export");
    try {
      return ((await getLedgerLines(query, { showReversed, offset: 0, all: true })) as unknown as LedgerPage<L>).lines;
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not export", null);
      return null;
    } finally {
      setBusy(null);
    }
  }

  return { page, showReversed, setShowReversed, waiting, busy, showMore, allLines, dialog };
}

/** The row under the lines shown: how many there are, and the button for the next ones. Nothing when all are shown. */
export function ShowMoreRow({ shown, count, colSpan, loading, onMore }: { shown: number; count: number; colSpan: number; loading: boolean; onMore: () => void }) {
  if (shown >= count) return null;
  return (
    <tr className="border-t border-line">
      <td colSpan={colSpan} className="px-2.5 py-2 text-center">
        <span className="mr-3 text-xs text-ink-2">
          {shown.toLocaleString("en-IN")} of {count.toLocaleString("en-IN")} lines shown
        </span>
        <Button variant="secondary" onClick={onMore} loading={loading}>
          Show {Math.min(LEDGER_PAGE, count - shown)} more
        </Button>
      </td>
    </tr>
  );
}
