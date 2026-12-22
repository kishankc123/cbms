"use client";

import { SearchSelect } from "@/components/ui/search-select";

// Choose the account a transaction belongs to by typing part of its name, code or heading; the list is grouped by kind of account and heading.
// Only accounts that can be posted to are offered: not a heading that has sub-accounts, not this bank account itself, and not the customer and
// supplier accounts (those are settled through Payments).

export type AccountOption = { id: string; code: string; name: string; category: string; subCategory: string | null; hasChildren: boolean };

const KIND: Record<string, string> = { asset: "Assets", liability: "Liabilities", equity: "Equity", income: "Income", expense: "Expenses" };

/** Accounts money can be recorded against from a bank line, leaving out the bank account itself. */
export const postableAccounts = (options: AccountOption[], bankLedgerId: string | null) =>
  options.filter((o) => !o.hasChildren && o.id !== bankLedgerId && !["1100", "2000"].some((c) => o.code === c || o.code.startsWith(c + ".")));

export function AccountPicker({ options, value, onChange }: { options: AccountOption[]; value: string; onChange: (accountId: string) => void }) {
  return (
    <SearchSelect
      aria-label="Account"
      value={value}
      options={options.map((o) => ({ id: o.id, code: o.code, name: o.name, group: [KIND[o.category], o.subCategory].filter(Boolean).join(" · ") }))}
      placeholder="Type an account name or code"
      onChange={onChange}
    />
  );
}
