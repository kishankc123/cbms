"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { setActiveFiscalYear } from "@/app/(app)/fiscal-year-actions";

/** Says that a list shows one fiscal year only, when that leaves records out, so a record of another year doesn't look lost. */
export function FiscalYearNote({ code, hidden, one, many }: { code: string | null; hidden: number; /** "invoice" / "invoices" */ one: string; many: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (!code || hidden === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink-2">
      <span>
        Showing fiscal year {code} only. {hidden === 1 ? `1 ${one} is` : `${hidden} ${many} are`} dated in another year.
      </span>
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            await setActiveFiscalYear("all_time");
            router.refresh();
          })
        }
        className="text-accent-text hover:underline disabled:opacity-60"
      >
        Show all years
      </button>
    </div>
  );
}
