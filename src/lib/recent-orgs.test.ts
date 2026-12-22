import { describe, expect, it } from "vitest";
import { parseRecent, switcherList, withOpened } from "./recent-orgs";

const orgs = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => ({ tenantId: id, companyName: `Company ${id.toUpperCase()}` }));
const ids = (list: { tenantId: string }[]) => list.map((o) => o.tenantId).join("");

describe("the company switcher's list", () => {
  it("puts the last three opened on top and never lists one twice", () => {
    const got = switcherList(orgs, ["g", "b", "h", "a"], "");
    expect([ids(got.recent), ids(got.others)]).toEqual(["gbh", "acdef"]);
  });
  it("skips a recent company that is no longer yours", () => {
    expect(ids(switcherList(orgs, ["gone", "g", "b", "h"], "").recent)).toBe("gbh");
  });
  it("searches every company, whatever the case", () => {
    const got = switcherList(orgs, ["g"], " company G ");
    expect([ids(got.recent), ids(got.others)]).toEqual(["", "g"]);
  });
  it("leaves a short list as it is", () => {
    const got = switcherList(orgs.slice(0, 6), ["c"], "");
    expect([ids(got.recent), ids(got.others)]).toEqual(["", "abcdef"]);
  });
  it("moves the company just opened to the front", () => {
    expect(withOpened(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
    expect(withOpened(Array.from({ length: 10 }, (_, i) => String(i)), "new")).toHaveLength(10);
  });
  it("reads nothing from a damaged note", () => {
    expect([parseRecent(null), parseRecent("{oops"), parseRecent('{"a":1}'), parseRecent('["a",2]')]).toEqual([[], [], [], ["a"]]);
  });
});
