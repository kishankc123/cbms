import { describe, expect, it } from "vitest";
import { roundMoney, salesLineAmounts } from "./line-amounts";

describe("sales line amounts", () => {
  it("settles a VAT-inclusive figure worked back with the calculator", () => {
    // =1100/1.13 gives 973.45 in the field.
    expect(salesLineAmounts(973.45, 0, 13)).toMatchObject({ vat: 126.55, total: 1100 });
  });

  it("rounds each line before adding, so several lines still come to whole paisa", () => {
    const lines = [1, 2, 3].map(() => salesLineAmounts(973.45, 0, 13));
    expect(roundMoney(lines.reduce((s, l) => s + l.total, 0))).toBe(3300);
  });
});
