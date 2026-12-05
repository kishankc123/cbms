import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  date,
  boolean,
  numeric,
  pgEnum,
  AnyPgColumn,
  index,
  jsonb,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { tenants } from "./tenancy";
import { paymentModes } from "./payment-modes";
import { accounts } from "./accounts";
import { fiscalYears } from "./fiscal";
import { projects } from "./projects";

export const journalSourceTypeEnum = pgEnum("journal_source_type", [
  "sale",
  "purchase",
  "expense",
  "payment",
  "receipt",
  "bank_adjustment",
  "manual",
  "payroll",
  "opening_balance",
  "inter_transfer",
  "tax_assessment",
  "sales_return",
  "purchase_return",
  "advance_application",
  "stock_adjustment",
  "asset_purchase",
  "asset_depreciation",
  "asset_disposal",
  "asset_writeoff",
]);

// The ledger core. Every financial event produces one of these. Never hard-deleted —
// corrections are made via a reversing entry referencing reversalOfId.
export const journalEntries = pgTable("journal_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  entryDate: date("entry_date").notNull(),
  // Nullable: null for an entry dated before this tenant had any fiscal_years row on record (an
  // ungenerated past/future year — see resolveFiscalYearId in lib/fiscal.ts), never force-created
  // just because a transaction happened to land there. Recorded once at posting time rather than
  // always recomputed from entryDate, so a later edit to a fiscal year's boundaries can't silently
  // reassign which year an already-posted transaction belongs to.
  fiscalYearId: uuid("fiscal_year_id").references(() => fiscalYears.id),
  referenceNumber: text("reference_number"),
  sourceType: journalSourceTypeEnum("source_type").notNull(),
  sourceId: uuid("source_id"),
  memo: text("memo"),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  isReversed: boolean("is_reversed").notNull().default(false),
  reversalOfId: uuid("reversal_of_id").references((): AnyPgColumn => journalEntries.id),
}, (t) => [
  // What the reports and the dashboard filter on: an organization's entries in a date range, an entry's source document, and the reversal of an entry.
  index("journal_entries_tenant_date").on(t.tenantId, t.entryDate),
  index("journal_entries_source").on(t.sourceType, t.sourceId),
  index("journal_entries_reversal_of").on(t.reversalOfId),
]);

// SUM(debitAmount) must equal SUM(creditAmount) for a given journalEntryId.
// Enforced in the posting service (see src/lib/ledger/post.ts), not just at the DB layer,
// because it's a cross-row invariant.
export const journalLines = pgTable("journal_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  journalEntryId: uuid("journal_entry_id")
    .notNull()
    .references(() => journalEntries.id, { onDelete: "cascade" }),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id),
  debitAmount: numeric("debit_amount", { precision: 18, scale: 2 }).notNull().default("0"),
  creditAmount: numeric("credit_amount", { precision: 18, scale: 2 }).notNull().default("0"),
  description: text("description"),
  // On a cash/bank/wallet line: how the money moved (Cash, Cheque, Fonepay, ...). The name is kept so history still reads right
  // if the mode is renamed or deleted. Blank on everything posted before modes existed.
  paymentModeId: uuid("payment_mode_id").references(() => paymentModes.id, { onDelete: "set null" }),
  paymentModeName: text("payment_mode_name"),
  // The project this cost or revenue belongs to, when project accounting is used. Only income and expense lines carry one in practice; a reversal copies it.
  projectId: uuid("project_id").references(() => projects.id),
}, (t) => [
  // A balance or movement for some accounts, and every line of an entry.
  index("journal_lines_account").on(t.accountId),
  index("journal_lines_entry").on(t.journalEntryId),
  index("journal_lines_project").on(t.projectId).where(sql`${t.projectId} is not null`),
]);

/** A cash count from the Daybook: the notes someone counted in a cash account at the end of a day, against what the books say. It posts nothing; the books are not changed by it. */
export const daybookCashCounts = pgTable("daybook_cash_counts", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  countDate: date("count_date").notNull(),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  /** Note value -> how many notes, e.g. {"1000": 12, "500": 3}. */
  notes: jsonb("notes").notNull().default({}),
  /** Coins and anything else counted that is not a listed note. */
  otherAmount: numeric("other_amount", { precision: 18, scale: 2 }).notNull().default("0"),
  countedTotal: numeric("counted_total", { precision: 18, scale: 2 }).notNull(),
  /** What the books said the account held at the end of that day when the count was saved. */
  bookBalance: numeric("book_balance", { precision: 18, scale: 2 }).notNull(),
  remark: text("remark"),
  countedBy: uuid("counted_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("daybook_cash_counts_day_account").on(t.tenantId, t.countDate, t.accountId)]);
