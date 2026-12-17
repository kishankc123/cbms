import crypto from "crypto";
import { importedDate } from "@/lib/calendar";

export type ColumnMapping = {
  date: string;
  description?: string;
  debit?: string;
  credit?: string;
  amount?: string;
  reference?: string;
  balance?: string;
};

/** A row of the file that is not imported, and why: no readable date, or no amount. `line` counts the statement's rows from 1; `text` is what the row says, to find it. */
export type SkippedStatementRow = { line: number; reason: "no_date" | "no_amount"; text: string };

export type NormalizedStatementRow = {
  transactionDate: string; // YYYY-MM-DD
  description: string;
  reference: string;
  amount: number; // signed: positive = money in, negative = money out
  runningBalance: number | null;
  dedupeHash: string;
  raw: string[];
};

function parseAmount(cell: string | undefined): number {
  if (!cell) return 0;
  const cleaned = cell.replace(/[,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function columnIndex(headers: string[], name: string | undefined): number {
  if (!name) return -1;
  return headers.findIndex((h) => h.trim().toLowerCase() === name.trim().toLowerCase());
}

// Applies a column mapping to raw parsed rows, producing signed amounts and
// a dedupe hash per row — the mapping is resolved once per import, not
// hard-coded to any particular bank's column names. Dates are read as dd/mm/yyyy in AD or BS; a row whose date can't be read is skipped.
export function normalizeStatementRows(
  headers: string[],
  rows: string[][],
  mapping: ColumnMapping
): { valid: NormalizedStatementRow[]; skipped: number; skippedRows: SkippedStatementRow[] } {
  const dateIdx = columnIndex(headers, mapping.date);
  const descIdx = columnIndex(headers, mapping.description);
  const debitIdx = columnIndex(headers, mapping.debit);
  const creditIdx = columnIndex(headers, mapping.credit);
  const amountIdx = columnIndex(headers, mapping.amount);
  const referenceIdx = columnIndex(headers, mapping.reference);
  const balanceIdx = columnIndex(headers, mapping.balance);

  const valid: NormalizedStatementRow[] = [];
  const skippedRows: SkippedStatementRow[] = [];
  const skip = (rowIndex: number, row: string[], reason: SkippedStatementRow["reason"]) =>
    skippedRows.push({ line: rowIndex + 1, reason, text: row.map((c) => (c ?? "").trim()).filter(Boolean).join(" · ").slice(0, 120) });
  // Two identical transactions on the same day are two transactions: the n-th identical row in a file gets its own
  // identity (the first keeps the plain one, so files imported earlier still match), and re-importing the same
  // file — or an overlapping one — still recognises every row.
  const occurrences = new Map<string, number>();

  for (const [rowIndex, row] of rows.entries()) {
    const transactionDate = importedDate(dateIdx >= 0 ? row[dateIdx] : undefined).iso;
    if (!transactionDate) {
      skip(rowIndex, row, "no_date");
      continue;
    }

    const description = descIdx >= 0 ? (row[descIdx] ?? "").trim() : "";
    const reference = referenceIdx >= 0 ? (row[referenceIdx] ?? "").trim() : "";
    const runningBalance = balanceIdx >= 0 ? parseAmount(row[balanceIdx]) : null;

    let amount: number;
    if (debitIdx >= 0 || creditIdx >= 0) {
      const debit = debitIdx >= 0 ? parseAmount(row[debitIdx]) : 0;
      const credit = creditIdx >= 0 ? parseAmount(row[creditIdx]) : 0;
      amount = credit - Math.abs(debit);
    } else {
      amount = parseAmount(amountIdx >= 0 ? row[amountIdx] : undefined);
    }

    if (amount === 0) {
      skip(rowIndex, row, "no_amount");
      continue;
    }

    const key = `${transactionDate}|${amount.toFixed(2)}|${description}|${reference}`;
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    const dedupeHash = crypto
      .createHash("sha256")
      .update(occurrence === 1 ? key : `${key}|#${occurrence}`)
      .digest("hex");

    valid.push({ transactionDate, description, reference, amount, runningBalance, dedupeHash, raw: row });
  }

  return { valid, skipped: skippedRows.length, skippedRows };
}

// Words banks use for each column, in order of preference. Used when no layout has been saved for the account, so the person only checks
// the matches rather than making them all. Whole-word matches on the column's name, case ignored.
const GUESSES: [keyof ColumnMapping, RegExp][] = [
  ["date", /\b(txn|transaction|value|posting|tran)?\s*date\b|^date/i],
  ["description", /\b(particulars?|description|narration|details?|remarks?)\b/i],
  ["debit", /\b(debit|dr|withdrawals?|withdrawn|paid out|money out)\b/i],
  ["credit", /\b(credit|cr|deposits?|paid in|money in)\b/i],
  ["balance", /\bbalance\b/i],
  ["reference", /\b(ref(erence)?|cheque|chq|instrument)\b/i],
  ["amount", /\bamount\b/i],
];

/** A first guess at which column holds what, from the column names alone. A column is used once; an Amount column only when there is no Debit or Credit. */
export function guessColumnMapping(headers: string[]): ColumnMapping {
  const out: ColumnMapping = { date: "" };
  const used = new Set<string>();
  for (const [field, pattern] of GUESSES) {
    if (field === "amount" && (out.debit || out.credit)) continue;
    const h = headers.find((x) => !used.has(x) && pattern.test(x.trim()));
    if (h) {
      out[field] = h;
      used.add(h);
    }
  }
  return out;
}
