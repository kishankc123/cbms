import type { SelectHTMLAttributes } from "react";
import type { PurchaseGroups } from "@/lib/ledger/cost-groups";

/** The group a typed purchase is booked to. A group it already has stays in the list even when it is no longer offered for new ones. */
export function PurchaseGroupSelect({ value, groups, onChange, ...rest }: { value: string; groups: PurchaseGroups; onChange: (id: string) => void } & Omit<SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange">) {
  const kept = groups.choices.some((g) => g.id === value) ? undefined : groups.all.find((g) => g.id === value);
  return (
    <select {...rest} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose group</option>
      {[...groups.choices, ...(kept ? [kept] : [])].map((g) => (
        <option key={g.id} value={g.id}>
          {g.name}
        </option>
      ))}
    </select>
  );
}
