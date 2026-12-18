"use client";

import { createContext, useContext, useOptimistic, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { TableSkeleton } from "@/components/ui/skeleton";
import { Tabs } from "@/components/ui/tabs";

const VIEWS = [
  { id: "invoices", label: "Invoices" },
  { id: "new", label: "Add new" },
] as const;
export type SalesView = (typeof VIEWS)[number]["id"];

/** Lets the entry form, which is rendered inside the page, send the person to the invoice list when they are done entering. */
const SalesViewContext = createContext<{ showInvoices: () => void }>({ showInvoices: () => {} });
export const useSalesView = () => useContext(SalesViewContext);

/**
 * The Sales page's two views — Add new and Invoices — as a switcher, so Sales is a single nav entry. The server sends only the
 * view being looked at (the other is null), so opening the list doesn't wait for what the entry form needs, or the other way round.
 */
export function SalesViewTabs({ view: shown, addNew, invoices }: { view: SalesView; addNew: ReactNode | null; invoices: ReactNode | null }) {
  const router = useRouter();
  const [, startNavigation] = useTransition();
  const [view, setView] = useOptimistic<SalesView>(shown);
  // A view already opened stays on the page, hidden, so a half-filled invoice survives a peek at the invoice list.
  const [kept, setKept] = useState({ addNew, invoices });
  if ((addNew && addNew !== kept.addNew) || (invoices && invoices !== kept.invoices)) setKept({ addNew: addNew ?? kept.addNew, invoices: invoices ?? kept.invoices });

  function open(next: SalesView) {
    if (next === view) return;
    // The month, page and filters of the list stay in the address, so it comes back as it was left.
    const params = new URLSearchParams(window.location.search);
    params.set("view", next);
    startNavigation(() => {
      setView(next);
      router.push(`/sales?${params}`, { scroll: false });
    });
  }

  return (
    <SalesViewContext.Provider value={{ showInvoices: () => open("invoices") }}>
    <div className="space-y-4">
      <PageHeader
        title="Sales"
        description="Record customer sales and review invoices."
        className="!mb-0"
        primary={view === "invoices" ? <Button variant="primary" icon={<Plus size={14} />} onClick={() => open("new")}>New invoice</Button> : undefined}
      />
      <Tabs items={VIEWS.map((v) => ({ id: v.id, label: v.label }))} value={view} onChange={(id) => open(id as SalesView)} />
      <div hidden={view !== "new"}>{kept.addNew ?? <TableSkeleton />}</div>
      <div hidden={view !== "invoices"}>{kept.invoices ?? <TableSkeleton rows={10} />}</div>
    </div>
    </SalesViewContext.Provider>
  );
}
