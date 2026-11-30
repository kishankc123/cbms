import { describe, expect, it } from "vitest";
import { isItemPurchase, saleStockMethod } from "./record-method";

describe("a saved sale keeps the method it was created with", () => {
  it("goes on moving stock when it already did", () => {
    expect(saleStockMethod({ movedStock: true, namesStockItem: true })).toBe("keep");
    // its item lines may all have been removed by an earlier edit
    expect(saleStockMethod({ movedStock: true, namesStockItem: false })).toBe("keep");
  });
  it("stays without stock when it named stock items but moved none", () => {
    expect(saleStockMethod({ movedStock: false, namesStockItem: true })).toBe("none");
  });
  it("follows the setting when stock never came into it", () => {
    expect(saleStockMethod({ movedStock: false, namesStockItem: false })).toBe("follow");
  });
});

describe("a saved stockable purchase", () => {
  it("is an item purchase when any line names an item, or its items are still to be added", () => {
    expect(isItemPurchase({ detailsPending: false, lineItems: [{ itemId: null }, { itemId: "a" }] })).toBe(true);
    expect(isItemPurchase({ detailsPending: true, lineItems: [] })).toBe(true);
  });
  it("is a typed purchase when no line names an item", () => {
    expect(isItemPurchase({ detailsPending: false, lineItems: [{ itemId: null }] })).toBe(false);
    expect(isItemPurchase({ detailsPending: false, lineItems: null })).toBe(false);
  });
});
