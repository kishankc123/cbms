import { describe, expect, it } from "vitest";
import { optionLabel, searchOptions, withAccountGroups } from "./search-options";

const accounts = [
  { id: "bank", code: "1010", name: "Bank", group: "Current assets" },
  { id: "nabil", code: "1010.01", name: "Nabil Bank", group: "Bank" },
  { id: "khatra", code: "1100.27", name: "Dj Khatra", group: "Customers" },
  { id: "supplier", code: "2000.09", name: "Khatra Suppliers", group: "Suppliers" },
  { id: "charges", code: "5200", name: "Bank charges", group: "Expenses" },
  { id: "cash", code: "1000", name: "Cash", group: "Current assets" },
];
const ids = (typed: string) => searchOptions(accounts, typed).map((o) => o.id);

describe("type-to-search lists", () => {
  it("finds by part of a name, names that start with it first", () => {
    expect(ids("khatra")).toEqual(["supplier", "khatra"]);
  });
  it("finds by code, the exact code first", () => {
    expect(ids("1010")).toEqual(["bank", "nabil"]);
    expect(ids("1100.27")).toEqual(["khatra"]);
  });
  it("finds by heading, and by words from different places", () => {
    expect(ids("customers")).toEqual(["khatra"]);
    expect(ids("KHATRA cust")).toEqual(["khatra"]);
  });
  it("puts a name before a heading that matches", () => {
    expect(ids("bank")).toEqual(["bank", "charges", "nabil"]);
  });
  it("still finds the account when its whole label is in the box", () => {
    expect(ids(optionLabel(accounts[2]))).toEqual(["khatra"]);
  });
  it("lists everything under its heading, each heading once, when nothing is typed", () => {
    expect(ids("  ")).toEqual(["bank", "cash", "nabil", "khatra", "supplier", "charges"]);
  });
  it("finds nothing when nothing matches", () => {
    expect(ids("zzz")).toEqual([]);
  });
  it("names the heading after the account above, else the sub-category, else the kind of account", () => {
    const chart = [
      { id: "1", code: "1100", name: "Accounts Receivable", category: "asset", subCategory: "Current Assets", parentAccountId: null },
      { id: "2", code: "1100.01", name: "Himal", category: "asset", subCategory: "Current Assets", parentAccountId: "1" },
      { id: "3", code: "5100", name: "Rent", category: "expense", subCategory: null, parentAccountId: "gone" },
    ];
    expect(withAccountGroups(chart).map((a) => a.group)).toEqual(["Current Assets", "Accounts Receivable", "Expenses"]);
  });
});
