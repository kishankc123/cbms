import { randomUUID } from "crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, journalEntries, journalLines } from "@/db/schema";
import { createTempOrg } from "@/test/temp-org";
import { visibleLedgerLines } from "./ledger-lines";
import { LEDGER_PAGE } from "./ledger-page-size";

// A ledger read a page at a time must say exactly what the whole ledger says.
let org: Awaited<ReturnType<typeof createTempOrg>>;
let permissions: string[] = ["report:ledger", "report:bank-book", "report:cash-book"];
vi.mock("@/lib/session", () => ({
  requireTenantSession: async () => ({ userId: org.userId, tenantId: org.tenantId, role: "staff", permissions: {}, calendar: "AD" }),
  can: (_s: unknown, module: string) => permissions.includes(module),
}));
const { cashBook, generalLedger } = await import("./reports");
const { getLedgerLines } = await import("@/app/(app)/reports/ledger-actions");

const d = (x: string) => new Date(x + "T00:00:00Z");
const [from, to] = ["2026-09-01", "2026-09-30"];
let cash: string, sales: string;

beforeAll(async () => {
  org = await createTempOrg("ZZ Ledger pages");
  const all = await db.select().from(accounts).where(eq(accounts.tenantId, org.tenantId));
  cash = all.find((a) => a.code === "1000")!.id;
  sales = all.find((a) => a.category === "income")!.id;
  const entries: (typeof journalEntries.$inferInsert)[] = [];
  const lines: (typeof journalLines.$inferInsert)[] = [];
  const post = (date: string, amount: number, over: Partial<typeof journalEntries.$inferInsert> = {}) => {
    const id = randomUUID();
    entries.push({ id, tenantId: org.tenantId, entryDate: date, sourceType: "manual", referenceNumber: `E${entries.length}`, createdBy: org.userId, ...over });
    const side = (x: number) => ({ debitAmount: Math.max(x, 0).toFixed(2), creditAmount: Math.max(-x, 0).toFixed(2) });
    lines.push({ journalEntryId: id, accountId: cash, ...side(amount) }, { journalEntryId: id, accountId: sales, ...side(-amount) });
    return id;
  };
  post("2026-08-10", 500);
  const early = post("2026-08-20", 40, { isReversed: true });
  post("2026-09-02", -40, { reversalOfId: early }); // a pair split by the edge of the period: it stays
  // Many on the same day and entered at the same instant, so only a fixed order keeps the pages together.
  for (let i = 0; i < 230; i++) {
    const date = `2026-09-${String(1 + (i % 12)).padStart(2, "0")}`;
    const amount = i % 5 === 4 ? -(i + 0.37) : i + 0.11;
    const undone = i % 23 === 0;
    const id = post(date, amount, { isReversed: undone });
    if (undone) post("2026-09-20", -amount, { reversalOfId: id });
  }
  await db.insert(journalEntries).values(entries);
  await db.insert(journalLines).values(lines);
});
afterAll(async () => {
  await org.remove();
});

describe("a ledger a page at a time", () => {
  for (const showReversed of [false, true]) {
    it(`has the lines, balances and totals of the whole ledger (reversed entries ${showReversed ? "shown" : "hidden"})`, async () => {
      for (const account of [cash, sales]) {
        const whole = await generalLedger(org.tenantId, account, d(from), d(to));
        const expected = visibleLedgerLines(whole.lines, whole.openingBalance, showReversed);
        const pages = [];
        for (let offset = 0; offset < expected.lines.length; offset += LEDGER_PAGE) pages.push(await generalLedger(org.tenantId, account, d(from), d(to), { showReversed, offset, limit: LEDGER_PAGE }));
        expect(pages).toHaveLength(3);
        expect(pages.flatMap((p) => p.lines)).toEqual(expected.lines);
        for (const p of pages) {
          expect(p.openingBalance).toBe(540);
          expect(p.count).toBe(expected.lines.length);
          expect(p.closingBalance).toBe(expected.lines.at(-1)!.runningBalance);
          expect(p.totalDebit).toBeCloseTo(expected.lines.reduce((s, l) => s + l.debit, 0), 2);
          expect(p.totalCredit).toBeCloseTo(expected.lines.reduce((s, l) => s + l.credit, 0), 2);
          expect(p.reversedPairs).toBe(10);
        }
      }
    });
  }

  it("the cash book agrees with the ledger of its account", async () => {
    const [book, ledger] = [await cashBook(org.tenantId, d(from), d(to), { showReversed: false }), await generalLedger(org.tenantId, cash, d(from), d(to), { showReversed: false })];
    expect(book.lines.map((l) => [l.entryId, l.runningBalance])).toEqual(ledger.lines.map((l) => [l.entryId, l.runningBalance]));
    expect(book.closingBalance).toBe(ledger.closingBalance);
  });

  it("an empty period shows the balance brought in and nothing else", async () => {
    expect(await generalLedger(org.tenantId, cash, d("2026-08-15"), d("2026-08-16"), { showReversed: false, limit: LEDGER_PAGE })).toMatchObject({ openingBalance: 500, lines: [], count: 0, totalDebit: 0, totalCredit: 0, closingBalance: 500 });
  });

  it("more lines and exports need the report's own permission, and the Bank Book is only for bank accounts", async () => {
    const more = await getLedgerLines({ book: "ledger", accountId: cash, from, to }, { showReversed: false, offset: LEDGER_PAGE });
    expect(more.lines).toHaveLength(LEDGER_PAGE);
    expect((await getLedgerLines({ book: "ledger", accountId: cash, from, to }, { showReversed: false, offset: 0, all: true })).lines).toHaveLength(more.count);
    await expect(getLedgerLines({ book: "bank", accountId: cash, from, to }, { showReversed: false, offset: 0 })).rejects.toThrow(/Not permitted/);
    permissions = ["report:cash-book"];
    await expect(getLedgerLines({ book: "ledger", accountId: cash, from, to }, { showReversed: false, offset: 0 })).rejects.toThrow(/Not permitted/);
    expect((await getLedgerLines({ book: "cash", accountId: null, from, to }, { showReversed: false, offset: 0 })).lines).toHaveLength(LEDGER_PAGE);
  });
});
