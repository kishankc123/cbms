import { describe, expect, it } from "vitest";
import { shortfallPostings, type ShortfallCost } from "./shortfall-rules";
import { namedStockItem } from "./names-stock-item";

const c = (date: string, cost: number, accountId = "beer"): ShortfallCost => ({ sourceId: "bill", date, accountId, projectId: null, cost });
const open = () => true;
const closedBefore = (d: string) => (x: string) => x >= d;

describe("corrections still to post", () => {
  it("a new one goes on the purchase's date, and nothing is posted twice", () => {
    expect(shortfallPostings([c("2026-09-10", 100)], [], open, "2026-12-16")).toEqual([c("2026-09-10", 100)]);
    expect(shortfallPostings([c("2026-09-10", 100)], [c("2026-09-10", 100)], open, "2026-12-16")).toEqual([]);
  });

  it("only the difference is posted when it changes, and it is taken back when no longer needed", () => {
    expect(shortfallPostings([c("2026-09-10", 60)], [c("2026-09-10", 100)], open, "2026-12-16")).toEqual([c("2026-09-10", -40)]);
    expect(shortfallPostings([], [c("2026-09-10", 100)], open, "2026-12-16")).toEqual([c("2026-09-10", -100)]);
  });

  it("follows the purchase when its date changes", () => {
    expect(shortfallPostings([c("2026-09-12", 100)], [c("2026-09-10", 100)], open, "2026-12-16")).toEqual([c("2026-09-10", -100), c("2026-09-12", 100)]);
  });

  it("goes on today when the purchase's month is closed, and stays there on later runs", () => {
    const isOpen = closedBefore("2026-10-01");
    expect(shortfallPostings([c("2026-09-10", 100)], [], isOpen, "2026-12-16")).toEqual([c("2026-12-16", 100)]);
    expect(shortfallPostings([c("2026-09-10", 100)], [c("2026-12-16", 100)], isOpen, "2026-12-20")).toEqual([]);
  });

  it("keeps groups apart", () => {
    expect(shortfallPostings([c("2026-09-10", 5), c("2026-09-10", 7, "wine")], [], open, "2026-12-16")).toHaveLength(2);
  });
});

describe("a typed line that names a stock item", () => {
  const names = ["Wine", "Red Wine 750ml", "Ox"];
  it("is found whatever the capitals and punctuation, the most exact name first", () => {
    expect(namedStockItem("2 cases red-wine 750ML", names)).toBe("Red Wine 750ml");
    expect(namedStockItem("wine", names)).toBe("Wine");
  });
  it("is not guessed from part of a word or a very short name", () => {
    expect(namedStockItem("Winery visit", names)).toBeNull();
    expect(namedStockItem("ox", names)).toBeNull();
    expect(namedStockItem("", names)).toBeNull();
  });
});
