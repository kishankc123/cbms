import { describe, expect, it } from "vitest";
import { issueCost, replayCosts, unitCostOf, type ReplayEvent } from "./cost";

// Product A: opening 20 units at 250 (5,000); 10 Sep buy 10 at 300; 15 Sep sell 10.
const opening = (quantity: number): ReplayEvent => ({ id: "open", date: "2026-09-01", order: 1, type: "opening", quantity, value: quantity * 250 });
const buy = (date: string, quantity: number, rate: number, id = "buy"): ReplayEvent => ({ id, date, order: 2, type: "purchase", quantity, value: quantity * rate });
const sale = (quantity: number): ReplayEvent => ({ id: "sale", date: "2026-09-15", order: 3, type: "sale", quantity: -quantity, value: 0 });

describe("cost of stock", () => {
  it("costs an issue at the average, clearing the whole value with the last unit", () => {
    expect(issueCost({ quantity: 30, value: 8000 }, 10, 999)).toBe(2666.67);
    expect(issueCost({ quantity: 4, value: 1000 }, 4, 999)).toBe(1000);
    // beyond what is on hand costs at the same average; with nothing on hand, at the standard price
    expect(issueCost({ quantity: 10, value: 1000 }, 15, 999)).toBe(1500);
    expect(issueCost({ quantity: 0, value: 0 }, 5, 40)).toBe(200);
    expect(unitCostOf({ quantity: 0, value: 0 }, 40)).toBe(40);
  });
});

describe("units sold before they were bought", () => {
  const e = (id: string, day: number, type: string, quantity: number, value = 0): ReplayEvent => ({ id, date: `2026-09-${String(day).padStart(2, "0")}`, order: day, type, quantity, value });

  it("are costed at what was paid once the purchase comes in, and what is left is worth its own price", () => {
    const r = replayCosts([e("p1", 1, "purchase", 10, 500), e("s", 5, "sale", -15), e("p2", 10, "purchase", 10, 700)], 0);
    expect(r.values.get("s")).toBe(-750); // the sale itself keeps the cost of its day
    expect(r.shortfalls).toEqual([{ inId: "p2", outId: "s", cost: 100 }]);
    expect([r.finalQuantity, r.finalValue]).toEqual([5, 350]);
  });

  it("a cheaper purchase takes some cost back", () => {
    const r = replayCosts([e("s", 5, "sale", -4), e("p", 10, "purchase", 4, 120)], 40);
    expect(r.shortfalls).toEqual([{ inId: "p", outId: "s", cost: -40 }]);
    expect([r.finalQuantity, r.finalValue]).toEqual([0, 0]);
  });

  it("the oldest sale is covered first, over as many purchases as it takes", () => {
    const r = replayCosts([e("a", 1, "sale", -5), e("b", 2, "sale", -3), e("p1", 3, "purchase", 6, 300), e("p2", 4, "purchase", 5, 350)], 40);
    expect(r.shortfalls).toEqual([
      { inId: "p1", outId: "a", cost: 50 },
      { inId: "p1", outId: "b", cost: 10 },
      { inId: "p2", outId: "b", cost: 60 },
    ]);
    expect([r.finalQuantity, r.finalValue]).toEqual([3, 210]);
  });

  it("nothing is corrected when the price was right, or when goods sold come back", () => {
    expect(replayCosts([e("s", 1, "sale", -5), e("p", 2, "purchase", 8, 320)], 40).shortfalls).toEqual([]);
    const back = replayCosts([e("s", 1, "sale", -5), e("r", 2, "sales_return", 2)], 40);
    expect([back.shortfalls.length, back.finalQuantity, back.finalValue]).toEqual([0, -3, -120]);
  });

  it("no money is lost to rounding", () => {
    const r = replayCosts([e("a", 1, "sale", -3), e("b", 2, "sale", -4), e("p", 3, "purchase", 11, 100)], 7.77);
    const cost = -(r.values.get("a")! + r.values.get("b")!) + r.shortfalls.reduce((s, x) => s + x.cost, 0);
    expect(Math.round((cost + r.finalValue) * 100) / 100).toBe(100);
  });
});

describe("replaying history in date order", () => {
  it("costs the sale at the average of what was on hand on its date", () => {
    const r = replayCosts([opening(20), buy("2026-09-10", 10, 300), sale(10)], 0);
    expect(r.values.get("sale")).toBe(-2666.67);
    expect(r.finalQuantity).toBe(20);
    expect(r.finalValue).toBe(5333.33);
  });

  it("an edit to the opening quantity re-costs the later sale", () => {
    const r = replayCosts([opening(25), buy("2026-09-10", 10, 300), sale(10)], 0);
    expect(r.values.get("sale")).toBe(-2642.86); // 9,250 / 35 per unit
  });

  it("a purchase entered late but dated earlier lowers the average the sale was costed at", () => {
    const r = replayCosts([opening(20), buy("2026-09-10", 10, 300), buy("2026-09-12", 10, 200, "late"), sale(10)], 0);
    expect(r.values.get("sale")).toBe(-2500); // 10,000 / 40 per unit on 15 Sep
  });

  it("reports where stock would drop below zero", () => {
    const r = replayCosts([opening(10), sale(18)], 0);
    expect(r.lowestQuantity).toBe(-8);
    expect(r.lowestDate).toBe("2026-09-15");
  });

  it("the opening balance comes first on its own day, whatever order things were entered in", () => {
    const a: ReplayEvent = { id: "a", date: "2026-09-01", order: 1, type: "purchase", quantity: 5, value: 500 };
    const o: ReplayEvent = { id: "o", date: "2026-09-01", order: 2, type: "opening", quantity: 5, value: 250 };
    const s: ReplayEvent = { id: "s", date: "2026-09-01", order: 3, type: "sale", quantity: -5, value: 0 };
    const r = replayCosts([a, o, s], 0);
    expect(r.values.get("s")).toBe(-375); // (250 + 500) / 10 per unit
  });
});
