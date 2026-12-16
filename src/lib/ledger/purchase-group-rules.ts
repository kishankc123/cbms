// Plain rules shared by the purchase forms: no database here.

type Group = { id: string; code: string };

/** Whether there is anything to pick: only the Purchases account (5050) means every bill simply goes there. */
export const hasGroups = (choices: Group[]) => choices.some((g) => g.code !== "5050");

/** The group a line or bill starts with, before one is picked: the one last used for the supplier, or the only one there is. */
export function startingGroup(choices: Group[], lastForSupplier?: string): string {
  if (lastForSupplier && choices.some((g) => g.id === lastForSupplier)) return lastForSupplier;
  return choices.length === 1 ? choices[0].id : "";
}

/** The group of each line of a bill: its own, otherwise that of the line above it, otherwise the starting one. */
export function lineGroups(own: (string | undefined)[], start: string): string[] {
  let above = start;
  return own.map((g) => (above = g || above));
}

/** For each supplier, the group of their newest bill that has one. Give the bills newest first. */
export function lastGroupBySupplier(bills: { vendorId: string | null; status: string; lineItems: { categoryId?: string | null }[] | null }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const b of bills) {
    const group = b.lineItems?.find((l) => l.categoryId)?.categoryId;
    if (b.vendorId && b.status !== "void" && group && !out[b.vendorId]) out[b.vendorId] = group;
  }
  return out;
}
