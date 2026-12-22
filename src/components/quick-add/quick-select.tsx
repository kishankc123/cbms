"use client";

import { SearchSelect } from "@/components/ui/search-select";

/** The type-to-search list with a "+ Add new" row under it. */
export function QuickSelect({
  className,
  ...rest
}: {
  value: string;
  options: { id: string; name: string }[];
  onChange: (id: string) => void;
  /** Left out for someone who may not add one: the list then has no "+ Add new". */
  onAddNew?: () => void;
  placeholder: string;
  addLabel?: string;
  /** Classes for the closed field, so it matches the fields around it. */
  className?: string;
  disabled?: boolean;
}) {
  return <SearchSelect className={className ?? "rounded border border-gray-300 bg-white px-2 py-1.5 text-sm"} {...rest} />;
}
