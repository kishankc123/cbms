import { describe, expect, it } from "vitest";
import { hasGroups, lastGroupBySupplier, lineGroups, startingGroup } from "./purchase-group-rules";

const two = [{ id: "beer", code: "5000.01" }, { id: "wine", code: "5000.02" }];

describe("purchase groups on the forms", () => {
  it("there is nothing to pick while Purchases is the only place to book to", () => {
    expect(hasGroups([{ id: "p", code: "5050" }])).toBe(false);
    expect(hasGroups([{ id: "beer", code: "5000.01" }])).toBe(true);
  });
  it("starts with the supplier's last group, or the only one, and otherwise asks", () => {
    expect(startingGroup(two, "wine")).toBe("wine");
    expect(startingGroup(two, "gone")).toBe("");
    expect(startingGroup(two)).toBe("");
    expect(startingGroup([two[0]])).toBe("beer");
  });
  it("a line without a group follows the line above it", () => {
    expect(lineGroups([undefined, "wine", "", "beer"], "beer")).toEqual(["beer", "wine", "wine", "beer"]);
    expect(lineGroups([undefined, "wine"], "")).toEqual(["", "wine"]);
  });
  it("remembers the newest bill of each supplier that has a group, leaving out void ones", () => {
    const bill = (vendorId: string | null, group: string | null, status = "paid") => ({ vendorId, status, lineItems: [{ categoryId: group }] });
    expect(lastGroupBySupplier([bill("a", "x", "void"), bill("a", null), bill("a", "wine"), bill("a", "beer"), bill(null, "beer"), { vendorId: "b", status: "paid", lineItems: null }])).toEqual({ a: "wine" });
  });
});
