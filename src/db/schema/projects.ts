import { sql } from "drizzle-orm";
import { pgTable, uuid, text, boolean, date, numeric, timestamp, jsonb, uniqueIndex, index } from "drizzle-orm/pg-core";
import { tenants, users } from "./tenancy";
import { accounts } from "./accounts";
import { customers } from "./sales";
import { employees } from "./payroll";

// Project accounting: an optional tag on cost and revenue lines, never a second set of books. The ledger, VAT and the statutory reports are
// unchanged; a project's page is a filtered view of the same entries. Everything here sits behind the organization's own switch.

/** One row per organization that has ever looked at the switch. Missing = off. */
export const projectSettings = pgTable("project_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().unique().references(() => tenants.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** A short reference people may use ("KRR-01"); optional. */
    code: text("code"),
    customerId: uuid("customer_id").references(() => customers.id),
    description: text("description"),
    startDate: date("start_date").notNull(),
    /** Open-ended when blank. */
    endDate: date("end_date"),
    /** What the customer is expected to pay in all, with VAT left out. Blank when not known. */
    contractValue: numeric("contract_value", { precision: 18, scale: 2 }),
    /** active: takes new entries. closed: no new entries are assigned to it; what is there stays. */
    status: text("status").$type<"active" | "closed">().notNull().default("active"),
    /** A closed project hidden from the default lists. */
    archived: boolean("archived").notNull().default(false),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("projects_tenant_name").on(t.tenantId, sql`lower(${t.name})`),
    uniqueIndex("projects_tenant_code").on(t.tenantId, sql`lower(${t.code})`).where(sql`${t.code} is not null`),
    index("projects_tenant_status").on(t.tenantId, t.status),
  ]
);

/** What a project is expected to cost, by expense account: shown beside what has actually been spent on that account. */
export const projectBudgets = pgTable(
  "project_budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").notNull().references(() => accounts.id),
    amount: numeric("amount", { precision: 18, scale: 2 }).notNull(),
  },
  (t) => [uniqueIndex("project_budgets_project_account").on(t.projectId, t.accountId)]
);

/** How one document's cost is shared between projects when it is not all one project's: an expense split by amount. A null project is the part that stays unassigned. */
export const projectSplits = pgTable(
  "project_splits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    /** "expense" for now. */
    sourceType: text("source_type").notNull(),
    sourceId: uuid("source_id").notNull(),
    projectId: uuid("project_id").references(() => projects.id),
    amount: numeric("amount", { precision: 18, scale: 2 }).notNull(),
  },
  (t) => [index("project_splits_source").on(t.tenantId, t.sourceType, t.sourceId)]
);

/**
 * How an employee's time is shared between projects, from a month on. All the rows of one employee with the same effectiveFrom are one set; the latest set that
 * has started applies when a salary sheet is finalised. Shares that don't add up to 100 leave the rest as company overhead.
 */
export const employeeProjectAllocations = pgTable(
  "employee_project_allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id),
    percent: numeric("percent", { precision: 5, scale: 2 }).notNull(),
    effectiveFrom: date("effective_from").notNull(),
  },
  (t) => [uniqueIndex("employee_project_allocations_set").on(t.employeeId, t.effectiveFrom, t.projectId), index("employee_project_allocations_tenant").on(t.tenantId, t.effectiveFrom)]
);

export type StockIssueLine = { itemId: string; quantity: number; cost: number };

/** Stock taken out of the store for a project (it becomes the project's cost at average cost), or put back when unused. */
export const projectStockIssues = pgTable(
  "project_stock_issues",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id),
    issueNumber: text("issue_number").notNull(),
    issueDate: date("issue_date").notNull(),
    /** issue: out of the store to the project. return: unused stock back into the store. */
    direction: text("direction").$type<"issue" | "return">().notNull(),
    note: text("note"),
    lines: jsonb("lines").$type<StockIssueLine[]>().notNull().default([]),
    total: numeric("total", { precision: 18, scale: 2 }).notNull().default("0"),
    status: text("status").$type<"posted" | "void">().notNull().default("posted"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("project_stock_issues_number").on(t.tenantId, t.issueNumber), index("project_stock_issues_project").on(t.tenantId, t.projectId)]
);
