import { describe, expect, it } from "vitest";
import { scoreMatch, suggestCombinations, suggestMatches, type EntryToMatch, type LineToMatch } from "./matching";

const line = (id: string, date: string, amount: number, description = "", reference = ""): LineToMatch => ({ id, date, amount, description, reference });
const entry = (journalLineId: string, date: string, amount: number, memo: string | null = null, reference: string | null = null): EntryToMatch => ({ journalLineId, date, amount, memo, description: null, reference });

describe("scoring one book entry against one bank line", () => {
  it("needs the same amount, the same way round, within ten days", () => {
    expect(scoreMatch(line("l", "2026-09-10", 100), entry("e", "2026-09-10", 100.01))).toBeNull();
    expect(scoreMatch(line("l", "2026-09-10", 100), entry("e", "2026-09-10", -100))).toBeNull();
    expect(scoreMatch(line("l", "2026-09-10", 100), entry("e", "2026-09-21", 100))).toBeNull();
    expect(scoreMatch(line("l", "2026-09-10", 100), entry("e", "2026-09-20", 100))).toBe(50);
  });
  it("adds up the date, the reference and the wording", () => {
    expect(scoreMatch(line("l", "2026-09-10", 100, "Sale", "R1"), entry("e", "2026-09-10", 100, "Sale", "R1"))).toBe(100);
    expect(scoreMatch(line("l", "2026-09-10", 100), entry("e", "2026-09-08", 100))).toBe(60);
    expect(scoreMatch(line("l", "2026-09-10", 100), entry("e", "2026-09-04", 100))).toBe(55);
  });
});

describe("suggesting for the whole account", () => {
  it("gives an entry to one bank line only, the surest first", () => {
    const got = suggestMatches([line("a", "2026-09-12", 500), line("b", "2026-09-10", 500)], [entry("e", "2026-09-10", 500)]);
    expect([...got.keys()]).toEqual(["b"]);
  });
  it("gives two bank lines of the same amount an entry each", () => {
    const got = suggestMatches([line("a", "2026-09-10", 500), line("b", "2026-09-10", 500)], [entry("e1", "2026-09-10", 500), entry("e2", "2026-09-10", 500)]);
    expect(new Set([...got.values()].map((s) => s.journalLineId))).toEqual(new Set(["e1", "e2"]));
  });
  it("calls only a sure one exact", () => {
    const got = suggestMatches([line("a", "2026-09-10", 1, "Rent", "R"), line("b", "2026-09-10", 2)], [entry("e1", "2026-09-10", 1, "Rent", "R"), entry("e2", "2026-09-10", 2)]);
    expect([got.get("a")!.tier, got.get("b")!.tier]).toEqual(["exact", "suggested"]);
  });
  it("adds entries up for a line with no single match, never using one twice", () => {
    const lines = [line("a", "2026-09-10", 300), line("b", "2026-09-11", 300), line("c", "2026-09-10", 100)];
    const entries = [entry("e1", "2026-09-10", 100), entry("e2", "2026-09-10", 120), entry("e3", "2026-09-10", 180)];
    const single = suggestMatches(lines, entries);
    const combos = suggestCombinations(lines, entries, single);
    expect(single.get("c")!.journalLineId).toBe("e1");
    expect(combos.get("a")!.sort()).toEqual(["e2", "e3"]);
    expect(combos.has("b")).toBe(false);
  });
});
