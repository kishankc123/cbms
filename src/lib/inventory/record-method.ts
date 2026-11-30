// Switching Track COGS changes how NEW records are entered. A record already saved keeps the method it was created with, so editing it later can't
// quietly take its stock and cost of goods sold away, or give it some it never had. Plain rules: no database here.

/**
 * What editing a saved sales invoice does to stock:
 *  - "keep": it moved stock, so it goes on moving stock and posting cost of goods sold, even with Track COGS off;
 *  - "none": it names stock items but never moved any (made while Track COGS was off), so it still moves none;
 *  - "follow": it has nothing to do with stock yet, so the current setting decides.
 */
export type SaleStockMethod = "keep" | "none" | "follow";

export function saleStockMethod(saved: { movedStock: boolean; namesStockItem: boolean }): SaleStockMethod {
  if (saved.movedStock) return "keep";
  return saved.namesStockItem ? "none" : "follow";
}

/**
 * A saved stockable purchase is either entered with items (its value is in Inventory, and quantities in stock) or typed as text (its value is in a
 * Purchases account). One still waiting for its items is on the way to being the first kind.
 */
export function isItemPurchase(saved: { detailsPending: boolean; lineItems: { itemId?: string | null }[] | null }): boolean {
  return saved.detailsPending || (saved.lineItems ?? []).some((l) => Boolean(l.itemId));
}
