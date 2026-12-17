import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { guessColumnMapping, normalizeStatementRows } from "./normalize-rows";

const headers = ["Date", "Description", "Amount"];
const map = { date: "Date", description: "Description", amount: "Amount" };
const run = (rows: string[][]) => normalizeStatementRows(headers, rows, map).valid;

describe("statement import identity", () => {
  it("keeps two identical transactions on the same day as two transactions", () => {
    const rows = run([
      ["2026-09-01", "ATM withdrawal", "-5000"],
      ["2026-09-01", "ATM withdrawal", "-5000"],
      ["2026-09-02", "Deposit", "300"],
    ]);
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.dedupeHash)).size).toBe(3);
  });

  it("gives the first of any identical rows the plain identity, so earlier imports still match", () => {
    const [first] = run([["2026-09-01", "ATM withdrawal", "-5000"]]);
    expect(first.dedupeHash).toBe(createHash("sha256").update("2026-09-01|-5000.00|ATM withdrawal|").digest("hex"));
  });

  it("recognises every row again when the same file is imported twice, or an overlapping one", () => {
    const file = [
      ["2026-09-01", "ATM withdrawal", "-5000"],
      ["2026-09-01", "ATM withdrawal", "-5000"],
    ];
    const a = run(file).map((r) => r.dedupeHash);
    const b = run(file).map((r) => r.dedupeHash);
    expect(b).toEqual(a);
    // a later statement that starts with just the first of them: that row is already known, nothing else is
    const overlap = run([["2026-09-01", "ATM withdrawal", "-5000"]]).map((r) => r.dedupeHash);
    expect(overlap[0]).toBe(a[0]);
    expect(a[1]).not.toBe(a[0]);
  });
});

describe("rows left out of an import", () => {
  it("says which row and why: no readable date, or no amount", () => {
    const r = normalizeStatementRows(headers, [["2026-09-01", "Deposit", "300"], ["", "Opening note", "0"], ["2026-09-02", "Fee waived", "0"]], map);
    expect(r.valid).toHaveLength(1);
    expect(r.skipped).toBe(2);
    expect(r.skippedRows).toEqual([
      { line: 2, reason: "no_date", text: "Opening note · 0" },
      { line: 3, reason: "no_amount", text: "2026-09-02 · Fee waived · 0" },
    ]);
  });
});

describe("guessing the columns from their names", () => {
  it("matches the usual Nepali bank layouts", () => {
    expect(guessColumnMapping(["Txn Date", "Particulars", "Chq No", "Debit", "Credit", "Balance"])).toEqual({ date: "Txn Date", description: "Particulars", reference: "Chq No", debit: "Debit", credit: "Credit", balance: "Balance" });
    expect(guessColumnMapping(["Value Date", "Narration", "Withdrawals", "Deposits", "Balance"])).toEqual({ date: "Value Date", description: "Narration", debit: "Withdrawals", credit: "Deposits", balance: "Balance" });
  });
  it("uses one Amount column only when there is no Debit or Credit", () => {
    expect(guessColumnMapping(["Date", "Description", "Amount"])).toEqual({ date: "Date", description: "Description", amount: "Amount" });
    expect(guessColumnMapping(["Date", "Debit Amount", "Credit Amount"])).toEqual({ date: "Date", debit: "Debit Amount", credit: "Credit Amount" });
  });
  it("leaves out what it can't recognise", () => {
    expect(guessColumnMapping(["Col1", "Col2"])).toEqual({ date: "" });
  });
});
