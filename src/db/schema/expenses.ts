import { sql } from "drizzle-orm";
import { pgTable, uuid, text, timestamp, date, numeric, integer, jsonb, pgEnum, uniqueIndex, index, boolean } from "drizzle-orm/pg-core";
import { tenants, users } from "./tenancy";
import { accounts } from "./accounts";
import { vendors, billTypeEnum } from "./purchases";
import { projects } from "./projects";

export const expenseStatusEnum = pgEnum("expense_status", ["unpaid", "partially_paid", "paid", "void"]);

// How VAT applies to this expense — drives whether the VAT field is
// computed from the tenant's configured rate at all.
export const expenseTaxTreatmentEnum = pgEnum("expense_tax_treatment", ["taxable", "exempt", "zero_rated"]);

// Operating/other business expenses — distinct from the Purchases module
// (goods/inventory bought for resale) and the Payroll module (salaries),
// which must never be recorded here.
/** One file imported through Expenses > Import Expenses: what it brought in, so the whole import can be reviewed or undone together. */
export const expenseImports = pgTable(
  "expense_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    rowCount: integer("row_count").notNull().default(0),
    expenseCount: integer("expense_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    total: numeric("total", { precision: 18, scale: 2 }).notNull().default("0"),
    /** Suppliers this import created (ticked in the review). */
    suppliersCreated: jsonb("suppliers_created").$type<{ id: string; name: string }[]>().notNull().default([]),
    /** importing | completed | stopped (a row failed part-way) | undone | partly_undone */
    status: text("status").notNull().default("importing"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("expense_imports_tenant").on(t.tenantId, t.createdAt)]
);

export const expenses = pgTable("expenses", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  expenseNumber: text("expense_number").notNull(),
  expenseDate: date("expense_date").notNull(),
  // Must be a Direct/Indirect expense account from the Chart of Accounts —
  // never Cost of Goods Sold (Purchases) or Salaries (Payroll).
  categoryAccountId: uuid("category_account_id").notNull().references(() => accounts.id),
  vendorId: uuid("vendor_id").references(() => vendors.id),
  payeeName: text("payee_name"),
  description: text("description"),
  invoiceNumber: text("invoice_number"),
  invoiceDate: date("invoice_date"),
  // Optional — when set, an unpaid/partially-paid expense past this date
  // counts toward the "Overdue" summary card.
  dueDate: date("due_date"),
  // The kind of supporting bill (as on purchases). VAT can only be recorded on a VAT bill.
  billType: billTypeEnum("bill_type").notNull().default("no_bill"),
  // Whether the paper bill is physically in hand (an audit-readiness input). Null on expenses entered before it was asked.
  billAvailable: boolean("bill_available"),
  taxTreatment: expenseTaxTreatmentEnum("tax_treatment").notNull().default("taxable"),
  taxableAmount: numeric("taxable_amount", { precision: 18, scale: 2 }).notNull(),
  vatAmount: numeric("vat_amount", { precision: 18, scale: 2 }).notNull().default("0"),
  tdsAmount: numeric("tds_amount", { precision: 18, scale: 2 }).notNull().default("0"),
  // Which TDS heading the withheld amount belongs to, so TDS can be reported and deposited by heading.
  tdsHeadKey: text("tds_head_key"),
  otherTaxAmount: numeric("other_tax_amount", { precision: 18, scale: 2 }).notNull().default("0"),
  // subtotal = taxableAmount; total = subtotal + vatAmount + otherTaxAmount;
  // amountPayable = total - tdsAmount (TDS is withheld from the payee, not
  // an added cost — see expense-accounts.ts for the posting logic).
  subtotal: numeric("subtotal", { precision: 18, scale: 2 }).notNull(),
  total: numeric("total", { precision: 18, scale: 2 }).notNull(),
  amountPayable: numeric("amount_payable", { precision: 18, scale: 2 }).notNull(),
  amountPaid: numeric("amount_paid", { precision: 18, scale: 2 }).notNull().default("0"),
  status: expenseStatusEnum("status").notNull().default("unpaid"),
  /** Where the unpaid part sits in the ledger: the supplier's own payable account when the expense has a supplier, so it shows in the supplier's history; empty means the shared Expense Payable account. */
  payableAccountId: uuid("payable_account_id").references(() => accounts.id),
  /** Set when the expense came in through Import Expenses. */
  importId: uuid("import_id").references(() => expenseImports.id),
  /** The project this expense is a cost of, when project accounting is used. */
  projectId: uuid("project_id").references(() => projects.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("expenses_tenant_number").on(t.tenantId, t.expenseNumber), index("expenses_tenant_due").on(t.tenantId, t.dueDate), index("expenses_tenant_date").on(t.tenantId, t.expenseDate), index("expenses_tenant_description").on(t.tenantId, sql`lower(${t.description}) text_pattern_ops`)]);
